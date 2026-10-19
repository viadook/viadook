"use client";

import { Pause, Play, RotateCcw, RotateCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { TimelineMark, TimelinePause } from "./marks";
import { MarksList, MarksTimeline } from "./marks-timeline";
import { resultUrls } from "./queries";
import {
  activeSegment,
  clamp,
  clockTime,
  formatClock,
  localTimeMs,
  needsDriftCorrection,
  type Track,
} from "./timeline";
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
  pauses: TimelinePause[];
  marks: TimelineMark[];
  /** Ключ дорожки, которая показана крупно (меняется и из таблицы файлов). */
  mainKey: string | null;
  onMainChange: (key: string) => void;
  audioKey: string | null;
  onAudioChange: (key: string) => void;
};

function isTypingTarget(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof HTMLElement)) return false;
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
  pauses,
  marks,
  mainKey,
  onMainChange,
  audioKey,
  onAudioChange,
}: Props) {
  const t = useTranslations("results.player");
  const trackName = useTrackName();
  const videoTracks = tracks.filter((track) => track.kind === "video");
  const audioTracks = tracks.filter((track) => track.kind === "audio");

  const [timeMs, setTimeMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState<number>(1);

  const timeRef = useRef(0);
  const anchorRef = useRef({ t: 0, wall: 0 });
  const playingRef = useRef(false);
  const rateRef = useRef(1);
  const audioKeyRef = useRef(audioKey);
  const elements = useRef(new Map<string, HTMLMediaElement>());

  playingRef.current = playing;
  rateRef.current = rate;
  audioKeyRef.current = audioKey;

  /** Приводит каждый элемент в соответствие с моментом `t`: сегмент, позиция, пауза/воспроизведение. */
  const syncMedia = useCallback(
    (t: number, mode: "structure" | "drift" | "seek") => {
      // На самом конце шкалы смотрим на последний кадр, а не на «пустоту» после него
      const probe = Math.min(t, Math.max(totalMs - 1, 0));
      for (const track of tracks) {
        const el = elements.current.get(track.key);
        if (!el) continue;
        const isSilentAudio = track.kind === "audio" && track.key !== audioKeyRef.current;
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
        if (el.dataset.segment !== segment.fileId) {
          el.dataset.segment = segment.fileId;
          el.src = resultUrls.file(interviewId, segment.fileId);
          el.currentTime = expectedSec;
        } else if (mode !== "structure" && !el.seeking && el.readyState >= 2) {
          const threshold = mode === "seek" ? SEEK_THRESHOLD_MS : undefined;
          if (needsDriftCorrection(el.currentTime * 1000, expectedSec * 1000, threshold)) {
            el.currentTime = expectedSec;
          }
        }
        if (el.playbackRate !== rateRef.current) el.playbackRate = rateRef.current;
        if (playingRef.current) {
          // Закончившийся файл не трогаем: play() начал бы его с начала
          if (el.paused && !el.ended) el.play().catch(() => undefined);
        } else if (!el.paused) {
          el.pause();
        }
      }
    },
    [tracks, totalMs, interviewId],
  );

  const seek = useCallback(
    (ms: number) => {
      const next = clamp(ms, totalMs);
      timeRef.current = next;
      anchorRef.current = { t: next, wall: performance.now() };
      setTimeMs(next);
      syncMedia(next, "seek");
    },
    [totalMs, syncMedia],
  );

  // Ведущие часы: requestAnimationFrame + performance.now(), пока идёт воспроизведение
  useEffect(() => {
    if (!playing) return;
    anchorRef.current = { t: timeRef.current, wall: performance.now() };
    syncMedia(timeRef.current, "seek");
    let frame = 0;
    let lastShown = 0;
    let lastDriftCheck = performance.now();
    const tick = (now: number) => {
      const next = clockTime(anchorRef.current.t, now - anchorRef.current.wall, rate, totalMs);
      timeRef.current = next;
      const finished = next >= totalMs;
      if (finished || now - lastShown >= DISPLAY_MS) {
        lastShown = now;
        setTimeMs(next);
      }
      const checkDrift = now - lastDriftCheck >= DRIFT_CHECK_MS;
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

  // Остановка, смена скорости или звука: применить к элементам сразу
  // biome-ignore lint/correctness/useExhaustiveDependencies: пересинхронизируем при смене этих значений
  useEffect(() => {
    syncMedia(timeRef.current, "seek");
  }, [playing, rate, audioKey, syncMedia]);

  const togglePlay = useCallback(() => {
    if (!playingRef.current && timeRef.current >= totalMs) seek(0);
    setPlaying((value) => !value);
  }, [seek, totalMs]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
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
        el.addEventListener("seeked", onSeeked);
        return () => {
          el.removeEventListener("seeked", onSeeked);
          if (elements.current.get(key) === el) elements.current.delete(key);
        };
      };
      registrars.current.set(key, registrar);
    }
    return registrar;
  }, []);

  // Элементы появились (или пришли новые дорожки): показать первый кадр
  // biome-ignore lint/correctness/useExhaustiveDependencies: только при смене набора дорожек
  useEffect(() => {
    syncMedia(timeRef.current, "seek");
  }, [tracks]);

  if (tracks.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("noTracks")}</p>;
  }

  const main = videoTracks.find((track) => track.key === mainKey) ?? videoTracks[0] ?? null;
  const probe = Math.min(timeMs, Math.max(totalMs - 1, 0));

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="flex min-w-0 flex-col gap-3">
        {videoTracks.length > 0 && (
          <div className="grid grid-cols-3 gap-2">
            {videoTracks.map((track) => {
              const isMain = main?.key === track.key;
              const name = trackName(track);
              const active = activeSegment(track, probe) !== null;
              return (
                <div
                  key={track.key}
                  data-testid={isMain ? "main-tile" : "thumb-tile"}
                  className={cn(
                    "relative aspect-video overflow-hidden rounded-md border border-border bg-black",
                    isMain ? "order-first col-span-3 mx-auto w-full max-w-2xl" : "order-last",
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
                  <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-background/80 px-1.5 py-0.5 text-xs">
                    {name}
                  </span>
                  {!isMain && (
                    <button
                      type="button"
                      aria-label={t("makeMain", { name })}
                      onClick={() => onMainChange(track.key)}
                      className="absolute inset-0 cursor-pointer hover:bg-foreground/5 focus-visible:outline-2 focus-visible:outline-ring"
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

        <div className="flex flex-col gap-2 rounded-md border border-border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={t("back")}
              onClick={() => seek(timeRef.current - STEP_MS)}
            >
              <RotateCcw aria-hidden="true" />
            </Button>
            <Button type="button" aria-label={playing ? t("pause") : t("play")} onClick={togglePlay}>
              {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
              {playing ? t("pause") : t("play")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={t("forward")}
              onClick={() => seek(timeRef.current + STEP_MS)}
            >
              <RotateCw aria-hidden="true" />
            </Button>
            <span className="ml-1 font-mono text-sm tabular-nums" data-testid="player-time">
              {t("time", { current: formatClock(timeMs), total: formatClock(totalMs) })}
            </span>
            <fieldset className="ml-auto flex gap-1">
              <legend className="sr-only">{t("speed")}</legend>
              {RATES.map((value) => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={rate === value ? "default" : "outline"}
                  aria-pressed={rate === value}
                  onClick={() => setRate(value)}
                >
                  {t("rate", { rate: value })}
                </Button>
              ))}
            </fieldset>
          </div>
          <input
            type="range"
            aria-label={t("seek")}
            aria-valuetext={t("seekValue", { current: formatClock(timeMs), total: formatClock(totalMs) })}
            min={0}
            max={totalMs}
            step={100}
            value={timeMs}
            onChange={(event) => seek(Number(event.target.value))}
            className="w-full accent-primary"
          />
          <p className="text-xs text-muted-foreground">{t("hint")}</p>
        </div>

        <MarksTimeline totalMs={totalMs} timeMs={timeMs} pauses={pauses} marks={marks} onSeek={seek} />
      </div>

      <div className="flex flex-col gap-4">
        {audioTracks.length > 0 && (
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm font-medium">{t("audioTitle")}</legend>
            {audioTracks.map((track) => (
              <label key={track.key} className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="results-audio"
                  value={track.key}
                  checked={audioKey === track.key}
                  onChange={() => onAudioChange(track.key)}
                  className="accent-primary"
                />
                {trackName(track)}
              </label>
            ))}
          </fieldset>
        )}
        <MarksList marks={marks} onSeek={seek} />
      </div>
    </div>
  );
}
