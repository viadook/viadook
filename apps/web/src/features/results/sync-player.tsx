"use client";

import { Pause, Play, RotateCcw, RotateCw, Volume2, VolumeX } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { SourceIcon } from "@/components/source-icon";
import { Timecode } from "@/components/timecode";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { MediaStateOut, ResultFileOut, VoiceSignalOut } from "@/api/generated/types.gen";
import type { TimelineMark, TimelinePause } from "./marks";
import { ActivityTimeline } from "./activity-timeline";
import { MarksTimeline } from "./marks-timeline";
import { resultUrls } from "./queries";
import {
  activeSegment,
  clamp,
  clockTime,
  formatBytes,
  formatClock,
  localTimeMs,
  needsDriftCorrection,
  type Track,
} from "./timeline";
import { usePlaybackCache } from "./use-playback-cache";
import { useTrackName } from "./use-track-name";

const RATES = [0.5, 1, 1.5, 2] as const;
const STEP_MS = 5_000;
/** Как часто сверять `currentTime` элементов с ведущими часами. */
const DRIFT_CHECK_MS = 500;
/** Как часто обновлять отображаемое время (сами часы идут каждый кадр). */
const DISPLAY_MS = 100;
/** При перемотке допускаем меньший разброс, чтобы картинка сразу попала в нужную точку. */
const SEEK_THRESHOLD_MS = 50;

type Props = {
  interviewId: string;
  tracks: Track[];
  totalMs: number;
  startedAt?: string | null;
  pauses: TimelinePause[];
  marks: TimelineMark[];
  mediaStates?: MediaStateOut[];
  voiceSignals?: VoiceSignalOut[];
  files?: ResultFileOut[];
  /** Ключ дорожки, которая показана крупно (меняется и из таблицы файлов). */
  mainKey: string | null;
  onMainChange: (key: string) => void;
  /** Какие аудиодорожки слышно сейчас (можно несколько сразу). */
  audioKeys: string[];
  onAudioToggle: (key: string) => void;
  /** Просьба перемотать (например, из анализа): срабатывает при каждой смене `nonce`. */
  seekTo?: { ms: number; nonce: number } | null;
  /** Плеер скрыт другой вкладкой: остановить воспроизведение и не реагировать на клавиши. */
  suspended?: boolean;
  /** Боковая панель справа; получает текущее время плеера и перемотку. */
  side: (api: { timeMs: number; seek: (ms: number) => void }) => ReactNode;
};

function isTypingTarget(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof HTMLElement)) return false;
  // Меню выбора звука: стрелки и пробел принадлежат ему
  if (target.closest('[role="menu"]')) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return (target as HTMLInputElement).type !== "range";
  // Пробел на кнопке и ссылке нажимает их сами
  return key === " " && (tag === "BUTTON" || tag === "A");
}

export function SyncPlayer({
  interviewId,
  tracks,
  totalMs,
  startedAt = null,
  pauses,
  marks,
  mediaStates = [],
  voiceSignals = [],
  files = [],
  mainKey,
  onMainChange,
  audioKeys,
  onAudioToggle,
  seekTo = null,
  suspended = false,
  side,
}: Props) {
  const t = useTranslations("results.player");
  const trackName = useTrackName();
  const videoTracks = tracks.filter((track) => track.kind === "video");
  const audioTracks = tracks.filter((track) => track.kind === "audio");

  const [timeMs, setTimeMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState<number>(1);
  const [buffering, setBuffering] = useState(false);
  const [mediaFailed, setMediaFailed] = useState(false);
  const [playBlocked, setPlayBlocked] = useState(false);
  const cache = usePlaybackCache(interviewId, tracks);
  const { getUrl: getCachedUrl } = cache;
  const cachedAll = cache.total > 0 && cache.loaded === cache.total;

  const timeRef = useRef(0);
  const lastFrameRef = useRef(0);
  const bufferingRef = useRef(false);
  const mediaFailedRef = useRef(false);
  const playingRef = useRef(false);
  const rateRef = useRef(1);
  const audioKeysRef = useRef(audioKeys);
  const elements = useRef(new Map<string, HTMLMediaElement>());

  playingRef.current = playing;
  rateRef.current = rate;
  audioKeysRef.current = audioKeys;

  /** Приводит каждый элемент в соответствие с моментом `t`: сегмент, позиция, пауза/воспроизведение. */
  const syncMedia = useCallback(
    (t: number, mode: "structure" | "drift" | "seek", userGesture = false) => {
      // На самом конце шкалы смотрим на последний кадр, а не на «пустоту» после него
      const probe = Math.min(t, Math.max(totalMs - 1, 0));
      let waiting = false;
      let failed = false;
      for (const track of tracks) {
        const el = elements.current.get(track.key);
        if (!el) continue;
        const isSilentAudio = track.kind === "audio" && !audioKeysRef.current.includes(track.key);
        const segment = isSilentAudio ? null : activeSegment(track, probe);
        if (!segment) {
          if (!el.paused) el.pause();
          if (el.dataset.segment) {
            el.removeAttribute("src");
            delete el.dataset.segment;
            el.load();
          }
          continue;
        }
        const expectedSec = localTimeMs(segment, probe) / 1000;
        const cachedUrl = getCachedUrl(segment.fileId);
        const changedSegment = el.dataset.segment !== segment.fileId;
        const switchToCache =
          cachedUrl &&
          el.getAttribute("src") !== cachedUrl &&
          (!playingRef.current || mode === "seek" || cachedAll);
        if (changedSegment || switchToCache) {
          el.dataset.segment = segment.fileId;
          el.src = cachedUrl ?? resultUrls.file(interviewId, segment.fileId);
          el.currentTime = expectedSec;
          waiting = true;
        } else if (el.error) {
          failed = true;
          continue;
        } else if (
          mode === "seek" ||
          (mode === "drift" && !el.seeking && el.readyState >= HTMLMediaElement.HAVE_METADATA)
        ) {
          const threshold = mode === "seek" ? SEEK_THRESHOLD_MS : undefined;
          if (needsDriftCorrection(el.currentTime * 1000, expectedSec * 1000, threshold)) {
            el.currentTime = expectedSec;
          }
        }
        if (el.playbackRate !== rateRef.current) el.playbackRate = rateRef.current;
        if (!el.ended && (el.seeking || el.readyState < HTMLMediaElement.HAVE_FUTURE_DATA)) waiting = true;
      }

      const shouldPlay = playingRef.current && t < totalMs;
      for (const el of elements.current.values()) {
        // Запуск из пользовательского события разрешает звук. Ожидающий данных элемент
        // продолжает буферизацию, а готовые элементы ждут его на паузе.
        const stillLoading = el.seeking || el.readyState < HTMLMediaElement.HAVE_FUTURE_DATA;
        if (
          shouldPlay &&
          el.dataset.segment &&
          !el.error &&
          !el.ended &&
          (!waiting || stillLoading || userGesture)
        ) {
          if (el.paused) {
            const src = el.src;
            el.play().catch((error: unknown) => {
              if (
                error instanceof DOMException &&
                error.name === "NotAllowedError" &&
                el.src === src &&
                playingRef.current
              ) {
                playingRef.current = false;
                setPlaying(false);
                setPlayBlocked(true);
              }
            });
          }
        } else if (!el.paused) {
          el.pause();
        }
      }
      if (bufferingRef.current !== waiting) {
        bufferingRef.current = waiting;
        setBuffering(waiting);
      }
      if (mediaFailedRef.current !== failed) {
        mediaFailedRef.current = failed;
        setMediaFailed(failed);
      }
    },
    [tracks, totalMs, interviewId, getCachedUrl, cachedAll],
  );

  const seek = useCallback(
    (ms: number) => {
      const next = clamp(ms, totalMs);
      timeRef.current = next;
      lastFrameRef.current = performance.now();
      setTimeMs(next);
      syncMedia(next, "seek");
    },
    [totalMs, syncMedia],
  );

  // Общая шкала стоит, пока активные дорожки ждут данных или заканчивают перемотку.
  useEffect(() => {
    if (!playing) return;
    lastFrameRef.current = performance.now();
    let frame = 0;
    let lastShown = 0;
    let lastDriftCheck = performance.now();
    const tick = (now: number) => {
      const next = bufferingRef.current
        ? timeRef.current
        : clockTime(timeRef.current, Math.max(0, now - lastFrameRef.current), rate, totalMs);
      lastFrameRef.current = now;
      timeRef.current = next;
      const finished = next >= totalMs;
      if (finished || now - lastShown >= DISPLAY_MS) {
        lastShown = now;
        setTimeMs(next);
      }
      const checkDrift = !bufferingRef.current && now - lastDriftCheck >= DRIFT_CHECK_MS;
      if (checkDrift) lastDriftCheck = now;
      syncMedia(next, checkDrift ? "drift" : "structure");
      if (finished) {
        setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, rate, totalMs, syncMedia]);

  // Остановка, смена скорости или звука: применить к элементам сразу.
  // biome-ignore lint/correctness/useExhaustiveDependencies: пересинхронизируем при смене этих значений
  useEffect(() => {
    syncMedia(timeRef.current, "seek");
  }, [playing, rate, audioKeys, syncMedia]);

  // В паузе подхватываем готовые локальные файлы, даже если на шкале пока ничего не изменилось.
  // biome-ignore lint/correctness/useExhaustiveDependencies: cache.loaded меняется при появлении очередного Blob URL
  useEffect(() => {
    if (!playingRef.current) syncMedia(timeRef.current, "structure");
  }, [cache.loaded, syncMedia]);

  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  useEffect(() => {
    if (suspended) setPlaying(false);
  }, [suspended]);
  const seekToNonce = seekTo?.nonce;
  // biome-ignore lint/correctness/useExhaustiveDependencies: перематываем только по новой просьбе (nonce)
  useEffect(() => {
    if (seekTo) seek(seekTo.ms);
  }, [seekToNonce]);

  const togglePlay = useCallback(() => {
    const next = !playingRef.current;
    if (next && timeRef.current >= totalMs) seek(0);
    playingRef.current = next;
    setPlayBlocked(false);
    syncMedia(timeRef.current, "seek", next);
    setPlaying(next);
  }, [seek, syncMedia, totalMs]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (suspendedRef.current) return;
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target, event.key)) return;
      if (event.key === " ") {
        event.preventDefault();
        togglePlay();
      } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        // На радио-кнопках стрелки переключают выбор — их не перехватываем
        if (event.target instanceof HTMLInputElement && event.target.type === "radio") return;
        event.preventDefault();
        seek(timeRef.current + (event.key === "ArrowLeft" ? -STEP_MS : STEP_MS));
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [seek, togglePlay]);

  // Долгая перемотка закончилась, а часы уже стоят на другом месте: догоняем (в паузе; при игре это делает сверка)
  const syncRef = useRef(syncMedia);
  syncRef.current = syncMedia;
  const registrars = useRef(new Map<string, (el: HTMLMediaElement | null) => undefined | (() => void)>());
  const register = useCallback((key: string) => {
    let registrar = registrars.current.get(key);
    if (!registrar) {
      registrar = (el) => {
        if (!el) return;
        elements.current.set(key, el);
        const onSeeked = () => {
          if (!playingRef.current) syncRef.current(timeRef.current, "seek");
        };
        const onError = () => syncRef.current(timeRef.current, "structure");
        const onCanPlay = () => {
          if (!playingRef.current) syncRef.current(timeRef.current, "seek");
        };
        el.addEventListener("seeked", onSeeked);
        el.addEventListener("error", onError);
        el.addEventListener("canplay", onCanPlay);
        return () => {
          el.removeEventListener("seeked", onSeeked);
          el.removeEventListener("error", onError);
          el.removeEventListener("canplay", onCanPlay);
          if (elements.current.get(key) === el) elements.current.delete(key);
        };
      };
      registrars.current.set(key, registrar);
    }
    return registrar;
  }, []);

  if (tracks.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("noTracks")}</p>;
  }

  const main = videoTracks.find((track) => track.key === mainKey) ?? videoTracks[0] ?? null;
  const probe = Math.min(timeMs, Math.max(totalMs - 1, 0));
  const hasThumbs = videoTracks.length > 1;
  const playbackStatus = playBlocked
    ? t("playBlocked")
    : mediaFailed
      ? t("mediaError")
      : playing && buffering
        ? t("buffering")
        : "";

  return (
    <div className="grid min-h-0 min-w-0 flex-1 lg:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="flex min-h-0 min-w-0 flex-col gap-2 p-3">
        {videoTracks.length > 0 && (
          // Все плитки в одной сетке: при смене главной элементы <video> не пересоздаются
          <div
            className={cn(
              "grid min-h-64 flex-1 grid-cols-3 grid-rows-[minmax(0,1fr)_auto] gap-2 lg:min-h-0 lg:grid-rows-[auto_auto_auto_minmax(0,1fr)]",
              hasThumbs ? "lg:grid-cols-[minmax(0,1fr)_14rem]" : "lg:grid-cols-1",
            )}
          >
            {videoTracks.map((track) => {
              const isMain = main?.key === track.key;
              const name = trackName(track);
              const active = activeSegment(track, probe) !== null;
              return (
                <div
                  key={track.key}
                  data-testid={isMain ? "main-tile" : "thumb-tile"}
                  className={cn(
                    "relative overflow-hidden rounded-lg border bg-sidebar",
                    isMain
                      ? "order-first col-span-3 min-h-0 lg:col-span-1 lg:col-start-1 lg:row-span-4 lg:row-start-1"
                      : "order-last aspect-video lg:col-start-2 lg:self-start",
                  )}
                >
                  <video
                    ref={register(track.key)}
                    muted
                    playsInline
                    preload="auto"
                    aria-label={name}
                    data-track={track.key}
                    className="size-full object-contain"
                  />
                  {!active && (
                    <div className="absolute inset-0 flex items-center justify-center bg-muted p-2 text-center text-sm text-muted-foreground">
                      {t("noRecording")}
                    </div>
                  )}
                  <span className="pointer-events-none absolute bottom-1.5 left-1.5 inline-flex items-center gap-1.5 rounded-md bg-background/85 px-2 py-0.5 text-xs text-foreground">
                    <SourceIcon source={track.source} className="size-3.5" />
                    {name}
                  </span>
                  {!isMain && (
                    <button
                      type="button"
                      aria-label={t("makeMain", { name })}
                      onClick={() => onMainChange(track.key)}
                      className="absolute inset-0 cursor-pointer hover:bg-foreground/5 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset"
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}

        {audioTracks.map((track) => (
          // biome-ignore lint/a11y/useMediaCaption: запись речи интервью, субтитров у файлов нет
          <audio key={track.key} ref={register(track.key)} preload="auto" aria-label={trackName(track)} />
        ))}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={t("back")}
            onClick={() => seek(timeRef.current - STEP_MS)}
          >
            <RotateCcw aria-hidden="true" />5
          </Button>
          <Button
            type="button"
            size="icon"
            aria-label={playing ? t("pause") : t("play")}
            onClick={togglePlay}
          >
            {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={t("forward")}
            onClick={() => seek(timeRef.current + STEP_MS)}
          >
            5<RotateCw aria-hidden="true" />
          </Button>
          <Timecode className="ml-1 text-sm">
            <span data-testid="player-time">
              {t("time", { current: formatClock(timeMs), total: formatClock(totalMs) })}
            </span>
          </Timecode>
          <fieldset className="flex items-center gap-0.5 rounded-md border p-0.5">
            <legend className="sr-only">{t("speed")}</legend>
            {RATES.map((value) => (
              <Button
                key={value}
                type="button"
                size="xs"
                variant={rate === value ? "secondary" : "ghost"}
                aria-pressed={rate === value}
                onClick={() => setRate(value)}
              >
                {t("rate", { rate: value })}
              </Button>
            ))}
          </fieldset>
          {audioTracks.length > 0 && (
            <fieldset className="ml-auto flex min-w-0 flex-wrap items-center gap-1.5">
              <legend className="sr-only">{t("audioTitle")}</legend>
              <span aria-hidden="true" className="text-xs text-muted-foreground">
                {t("audioLabel")}
              </span>
              {audioTracks.map((track) => {
                const on = audioKeys.includes(track.key);
                return (
                  <Button
                    key={track.key}
                    type="button"
                    size="xs"
                    variant={on ? "secondary" : "outline"}
                    aria-pressed={on}
                    onClick={() => {
                      audioKeysRef.current = on
                        ? audioKeys.filter((key) => key !== track.key)
                        : [...audioKeys, track.key];
                      syncMedia(timeRef.current, "structure", !on);
                      onAudioToggle(track.key);
                    }}
                  >
                    {on ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}
                    {trackName(track)}
                  </Button>
                );
              })}
            </fieldset>
          )}
        </div>

        <MarksTimeline totalMs={totalMs} timeMs={timeMs} pauses={pauses} marks={marks} onSeek={seek} />
        <ActivityTimeline totalMs={totalMs} timeMs={timeMs} startedAt={startedAt} mediaStates={mediaStates} voiceSignals={voiceSignals} files={files} onSeek={seek} />
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {!cachedAll && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={cache.status === "loading" ? cache.cancel : cache.start}
            >
              {t(
                cache.status === "loading"
                  ? "cacheCancel"
                  : cache.status === "error"
                    ? "cacheRetry"
                    : "cacheStart",
              )}
            </Button>
          )}
          <span role="status">
            {cachedAll
              ? t("cacheReady")
              : cache.status === "error"
                ? t("cacheError")
                : cache.status === "loading" || cache.loaded > 0
                  ? t("cacheProgress", { done: cache.loaded, total: cache.total })
                  : t("cacheHint")}
          </span>
          {cache.status === "loading" && <Timecode>{formatBytes(cache.bytes)}</Timecode>}
        </div>
        <p role="status" className={cn("text-xs text-muted-foreground", !playbackStatus && "sr-only")}>
          {playbackStatus}
        </p>
        <p className="text-xs text-muted-foreground">{t("hint")}</p>
      </div>

      <aside className="flex min-h-96 min-w-0 flex-col border-t bg-card lg:min-h-0 lg:border-t-0 lg:border-l">
        {side({ timeMs, seek })}
      </aside>
    </div>
  );
}
