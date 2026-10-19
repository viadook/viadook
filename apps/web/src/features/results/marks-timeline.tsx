"use client";

import { useTranslations } from "next-intl";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { markName, type TimelineMark, type TimelinePause } from "./marks";
import { formatClock, percent } from "./timeline";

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

/** Полоса меток и пауз на той же шкале, что и плеер; щелчок по пустому месту перематывает. */
export function MarksTimeline({ totalMs, timeMs, pauses, marks, onSeek }: Props) {
  const t = useTranslations("results");
  const sourceLabel = (source: string) => t(`source.${source}` as "source.camera");

  function seekByPointer(event: React.MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    onSeek(((event.clientX - rect.left) / rect.width) * totalMs);
  }

  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-sm font-medium">{t("timeline.title")}</h3>
      {/* Клавиатурная перемотка — у ползунка плеера; полоса дублирует её для мыши */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: перемотка с клавиатуры есть у ползунка плеера */}
      <div
        role="presentation"
        data-testid="marks-timeline"
        title={t("timeline.label")}
        onClick={seekByPointer}
        className="relative h-12 cursor-pointer overflow-hidden rounded-md border border-border bg-muted/40"
      >
        {pauses.map((pause) => (
          <Tooltip key={`${pause.fromMs}-${pause.toMs}`}>
            <TooltipTrigger asChild>
              <div
                data-testid="timeline-pause"
                className="absolute inset-y-0 bg-status-paused/50"
                style={{
                  left: `${percent(pause.fromMs, totalMs)}%`,
                  width: `${Math.max(percent(pause.toMs, totalMs) - percent(pause.fromMs, totalMs), 0.3)}%`,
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
        {marks.map((mark) => {
          const name = markName(mark, t("marks.unnamed"));
          const left = percent(mark.startMs, totalMs);
          const isInterval = mark.endMs !== null;
          const width = isInterval ? Math.max(percent(mark.endMs ?? 0, totalMs) - left, 0.5) : 0;
          return (
            <Tooltip key={mark.id}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-testid="timeline-mark"
                  aria-label={t("marks.goto", { name })}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSeek(mark.startMs);
                  }}
                  className={cn(
                    "absolute focus-visible:outline-2 focus-visible:outline-ring",
                    isInterval
                      ? "bottom-1 h-3 rounded-sm bg-primary/70 hover:bg-primary"
                      : "inset-y-0 w-1.5 -translate-x-1/2 after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-foreground hover:after:bg-primary",
                  )}
                  style={isInterval ? { left: `${left}%`, width: `${width}%` } : { left: `${left}%` }}
                />
              </TooltipTrigger>
              <TooltipContent>
                <p className="font-medium">{name}</p>
                {mark.label && mark.stage && <p>{mark.stage}</p>}
                {mark.comment && <p>{mark.comment}</p>}
                <p>
                  {mark.endMs === null ? t("timeline.pointMark") : t("timeline.intervalMark")}:{" "}
                  {markTime(mark)}
                </p>
              </TooltipContent>
            </Tooltip>
          );
        })}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-status-live"
          style={{ left: `${percent(timeMs, totalMs)}%` }}
        />
      </div>
    </div>
  );
}

/** Список меток рядом с плеером: щелчок переходит к началу метки. */
export function MarksList({ marks, onSeek }: { marks: TimelineMark[]; onSeek: (ms: number) => void }) {
  const t = useTranslations("results.marks");
  return (
    <section aria-labelledby="results-marks-title" className="flex flex-col gap-2">
      <h3 id="results-marks-title" className="text-sm font-medium">
        {t("title")}
      </h3>
      {marks.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
          {marks.map((mark) => {
            const name = markName(mark, t("unnamed"));
            return (
              <li key={mark.id}>
                <button
                  type="button"
                  onClick={() => onSeek(mark.startMs)}
                  aria-label={t("goto", { name })}
                  className="flex w-full flex-col items-start rounded-md px-2 py-1 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span className="font-medium">{name}</span>
                  <span className="text-xs text-muted-foreground">{markTime(mark)}</span>
                  {mark.comment && <span className="text-xs text-muted-foreground">{mark.comment}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
