"use client";

import { Flag } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Timecode } from "@/components/timecode";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { markName, type TimelineMark, type TimelinePause } from "./marks";
import { rulerTicks } from "./ruler";
import { clamp, formatClock, percent } from "./timeline";

type Props = {
  totalMs: number;
  timeMs: number;
  pauses: TimelinePause[];
  marks: TimelineMark[];
  onSeek: (ms: number) => void;
};

function markTime(mark: TimelineMark): string {
  return mark.endMs === null
    ? formatClock(mark.startMs)
    : `${formatClock(mark.startMs)} – ${formatClock(mark.endMs)}`;
}

/** Штриховка паузы: полосы токеном `--status-paused`, чтобы отличалась от интервалов и в светлой, и в тёмной теме. */
const PAUSE_HATCH = "repeating-linear-gradient(135deg, var(--status-paused) 0 1.5px, transparent 1.5px 6px)";

/**
 * Полоса времени интервью: линейка со штрихами и подписями, паузы штриховкой, интервальные метки отрезками
 * на своей дорожке, точки флажками, маркер текущего момента. Клик и перетаскивание перематывают плеер,
 * наведение показывает время. С клавиатуры перематывает скрытый ползунок (и стрелки плеера).
 */
export function MarksTimeline({ totalMs, timeMs, pauses, marks, onSeek }: Props) {
  const t = useTranslations("results");
  const sourceLabel = (source: string) => t(`source.${source}` as "source.camera");
  const ticks = useMemo(() => rulerTicks(totalMs), [totalMs]);
  const [hoverMs, setHoverMs] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);

  function msAt(event: React.PointerEvent<HTMLDivElement> | React.MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return null;
    return clamp(((event.clientX - rect.left) / rect.width) * totalMs, totalMs);
  }

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    // Нажатие на метку или паузу — их собственное действие, не перемотка
    if ((event.target as HTMLElement).closest("button")) return;
    const ms = msAt(event);
    if (ms === null) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
    onSeek(ms);
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const ms = msAt(event);
    setHoverMs(ms);
    if (dragging && ms !== null) onSeek(ms);
  }

  function endDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (!dragging) return;
    setDragging(false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-sm font-semibold">{t("timeline.title")}</h3>
      {/* Клавиатурная перемотка — у скрытого ползунка и стрелок плеера; полоса дублирует её для мыши */}
      <div
        role="presentation"
        data-testid="marks-timeline"
        title={t("timeline.label")}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={() => setHoverMs(null)}
        className="relative h-14 cursor-pointer touch-none overflow-hidden rounded-md border bg-card select-none has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50"
      >
        <input
          type="range"
          className="sr-only"
          aria-label={t("timeline.seek")}
          aria-valuetext={t("timeline.seekValue", {
            current: formatClock(timeMs),
            total: formatClock(totalMs),
          })}
          min={0}
          max={totalMs}
          step={100}
          value={clamp(timeMs, totalMs)}
          onChange={(event) => onSeek(Number(event.target.value))}
        />

        {/* Паузы — штриховкой на всю высоту, под остальными элементами */}
        {pauses.map((pause) => (
          <Tooltip key={`${pause.fromMs}-${pause.toMs}`}>
            <TooltipTrigger asChild>
              <div
                data-testid="timeline-pause"
                className="absolute inset-y-0 border-x border-status-paused bg-status-paused-soft"
                style={{
                  left: `${percent(pause.fromMs, totalMs)}%`,
                  width: `${Math.max(percent(pause.toMs, totalMs) - percent(pause.fromMs, totalMs), 0.4)}%`,
                  backgroundImage: PAUSE_HATCH,
                }}
              />
            </TooltipTrigger>
            <TooltipContent>
              <p>{t("timeline.pause", { from: formatClock(pause.fromMs), to: formatClock(pause.toMs) })}</p>
              {pause.lost.length > 0 && (
                <p>{t("timeline.pauseLost", { sources: pause.lost.map(sourceLabel).join(", ") })}</p>
              )}
            </TooltipContent>
          </Tooltip>
        ))}

        {/* Линейка */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-4 border-b bg-card/70"
        >
          {ticks.map((tick) => (
            <span
              key={tick.ms}
              className="absolute bottom-0 flex h-full items-end"
              style={{ left: `${percent(tick.ms, totalMs)}%` }}
            >
              <span className={cn("block w-px bg-muted-foreground/50", tick.label ? "h-full" : "h-1.5")} />
              {tick.label ? (
                <Timecode className="absolute top-px left-1 text-xs leading-none text-muted-foreground">
                  {tick.label}
                </Timecode>
              ) : null}
            </span>
          ))}
        </div>

        {/* Дорожки: интервалы и точки */}
        <div className="absolute inset-x-0 top-4 bottom-0">
          <div className="relative mt-0.5 h-4">
            {marks
              .filter((mark) => mark.endMs !== null)
              .map((mark) => {
                const name = markName(mark, t("marks.unnamed"));
                const left = percent(mark.startMs, totalMs);
                const width = Math.max(percent(mark.endMs ?? 0, totalMs) - left, 0.6);
                return (
                  <Tooltip key={mark.id}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        data-testid="timeline-mark"
                        aria-label={t("marks.goto", { name })}
                        onClick={() => onSeek(mark.startMs)}
                        className="absolute inset-y-0 cursor-pointer overflow-hidden rounded-sm bg-primary/80 px-1 text-left text-xs leading-4 whitespace-nowrap text-primary-foreground outline-none hover:bg-primary focus-visible:ring-2 focus-visible:ring-ring"
                        style={{ left: `${left}%`, width: `${width}%` }}
                      >
                        {name}
                      </button>
                    </TooltipTrigger>
                    <MarkTip mark={mark} name={name} />
                  </Tooltip>
                );
              })}
          </div>
          <div className="relative mt-0.5 h-4">
            {marks
              .filter((mark) => mark.endMs === null)
              .map((mark) => {
                const name = markName(mark, t("marks.unnamed"));
                return (
                  <Tooltip key={mark.id}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        data-testid="timeline-mark"
                        aria-label={t("marks.goto", { name })}
                        onClick={() => onSeek(mark.startMs)}
                        className="absolute inset-y-0 flex w-4 cursor-pointer items-start justify-start text-foreground outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
                        style={{ left: `${percent(mark.startMs, totalMs)}%` }}
                      >
                        <Flag aria-hidden="true" className="size-3.5 fill-current" />
                      </button>
                    </TooltipTrigger>
                    <MarkTip mark={mark} name={name} />
                  </Tooltip>
                );
              })}
          </div>
        </div>

        {/* Курсор наведения и маркер текущего момента */}
        {hoverMs !== null ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 w-px bg-foreground/40"
            style={{ left: `${percent(hoverMs, totalMs)}%` }}
          >
            <Timecode className="absolute top-5 left-1 rounded bg-foreground px-1.5 py-0.5 text-xs text-background">
              {formatClock(hoverMs)}
            </Timecode>
          </div>
        ) : null}
        <div
          aria-hidden="true"
          data-testid="timeline-cursor"
          className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-primary"
          style={{ left: `${percent(timeMs, totalMs)}%` }}
        >
          <span className="absolute -top-px left-1/2 size-2 -translate-x-1/2 rounded-b-sm bg-primary" />
        </div>
      </div>
    </div>
  );
}

function MarkTip({ mark, name }: { mark: TimelineMark; name: string }) {
  const t = useTranslations("results");
  return (
    <TooltipContent>
      <p className="font-medium">{name}</p>
      {mark.label && mark.stage && <p>{mark.stage}</p>}
      {mark.comment && <p>{mark.comment}</p>}
      <p>
        {mark.endMs === null ? t("timeline.pointMark") : t("timeline.intervalMark")}: {markTime(mark)}
      </p>
    </TooltipContent>
  );
}

/** Список меток рядом с плеером: щелчок переходит к началу метки. */
export function MarksList({ marks, onSeek }: { marks: TimelineMark[]; onSeek: (ms: number) => void }) {
  const t = useTranslations("results.marks");
  return (
    <section aria-labelledby="results-marks-title" className="flex flex-col gap-2">
      <h3 id="results-marks-title" className="text-sm font-semibold">
        {t("title")}
      </h3>
      {marks.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="grid max-h-60 gap-1 overflow-y-auto sm:grid-cols-2">
          {marks.map((mark) => {
            const name = markName(mark, t("unnamed"));
            return (
              <li key={mark.id}>
                <button
                  type="button"
                  onClick={() => onSeek(mark.startMs)}
                  aria-label={t("goto", { name })}
                  className="flex w-full items-start gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  <Timecode className="shrink-0 pt-0.5 text-xs text-muted-foreground">
                    {markTime(mark)}
                  </Timecode>
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{name}</span>
                    {mark.comment && <span className="text-xs text-muted-foreground">{mark.comment}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
