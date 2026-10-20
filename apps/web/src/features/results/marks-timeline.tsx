"use client";

import { Flag, Pause } from "lucide-react";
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

/** Подпись внутри полосы: у подэтапа только его название («Группа / Подэтап» → «Подэтап»). */
function shortName(mark: TimelineMark, fallback: string): string {
  const full = markName(mark, fallback);
  if (mark.label) return full;
  const index = full.lastIndexOf(" / ");
  return index >= 0 ? full.slice(index + 3) : full;
}

/** Штриховка паузы: токен `--status-paused`, чтобы пауза читалась и в светлой, и в тёмной теме. */
const PAUSE_HATCH = "repeating-linear-gradient(135deg, var(--status-paused) 0 1.5px, transparent 1.5px 6px)";

const LANE = {
  ruler: "h-5",
  group: "h-5",
  child: "h-5",
  marks: "h-6",
  pauses: "h-5",
} as const;

/**
 * Шкала интервью по дорожкам: линейка; этапы (группа сверху, подэтап под ней); метки-флажки; паузы.
 * Клик и перетаскивание перематывают плеер, наведение показывает время. С клавиатуры перематывает
 * скрытый ползунок (и стрелки плеера).
 */
export function MarksTimeline({ totalMs, timeMs, pauses, marks, onSeek }: Props) {
  const t = useTranslations("results");
  const sourceLabel = (source: string) => t(`source.${source}` as "source.camera");
  const ticks = useMemo(() => rulerTicks(totalMs), [totalMs]);
  const [hoverMs, setHoverMs] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);

  const groups = marks.filter((m) => m.endMs !== null && m.depth !== 1);
  const children = marks.filter((m) => m.endMs !== null && m.depth === 1);
  const points = marks.filter((m) => m.endMs === null);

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

  function interval(mark: TimelineMark, style: string) {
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
            className={cn(
              "absolute inset-y-px cursor-pointer overflow-hidden rounded-sm px-1.5 text-left text-xs leading-[1.1rem] font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring",
              style,
            )}
            style={{ left: `${left}%`, width: `${width}%` }}
          >
            {shortName(mark, t("marks.unnamed"))}
          </button>
        </TooltipTrigger>
        <MarkTip mark={mark} name={name} />
      </Tooltip>
    );
  }

  const laneLabel = "flex items-center truncate pr-2 text-xs text-muted-foreground";

  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="sr-only">{t("timeline.title")}</h3>
      <div className="flex">
        <div aria-hidden="true" className="flex w-16 shrink-0 flex-col pr-1">
          <div className={LANE.ruler} />
          <div className={cn(laneLabel, LANE.group)}>{t("timeline.lanes.stages")}</div>
          <div className={cn(laneLabel, LANE.child)} />
          <div className={cn(laneLabel, LANE.marks)}>{t("timeline.lanes.marks")}</div>
          <div className={cn(laneLabel, LANE.pauses)}>{t("timeline.lanes.pauses")}</div>
        </div>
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
          className="relative min-w-0 flex-1 cursor-pointer touch-none overflow-hidden rounded-md border bg-card select-none has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50"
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

          {/* Пауза тонирует все дорожки, чтобы было видно, что в это время происходило */}
          {pauses.map((pause) => (
            <div
              key={`tint-${pause.fromMs}-${pause.toMs}`}
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 bg-status-paused/10"
              style={{
                left: `${percent(pause.fromMs, totalMs)}%`,
                width: `${Math.max(percent(pause.toMs, totalMs) - percent(pause.fromMs, totalMs), 0.4)}%`,
              }}
            />
          ))}

          <div aria-hidden="true" className={cn("pointer-events-none relative border-b", LANE.ruler)}>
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

          <div className={cn("relative", LANE.group)}>
            {groups.map((mark) =>
              interval(mark, "border border-primary/60 bg-primary/20 text-foreground hover:bg-primary/30"),
            )}
          </div>
          <div className={cn("relative", LANE.child)}>
            {children.map((mark) => interval(mark, "bg-primary text-primary-foreground hover:bg-primary/90"))}
          </div>

          <div className={cn("relative border-t border-dashed", LANE.marks)}>
            {points.map((mark) => {
              const name = markName(mark, t("marks.unnamed"));
              return (
                <Tooltip key={mark.id}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      data-testid="timeline-mark"
                      aria-label={t("marks.goto", { name })}
                      onClick={() => onSeek(mark.startMs)}
                      className="absolute inset-y-0 flex w-4 -translate-x-1/2 cursor-pointer items-center justify-center text-primary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      style={{ left: `${percent(mark.startMs, totalMs)}%` }}
                    >
                      <Flag aria-hidden="true" className="size-4 fill-current" />
                    </button>
                  </TooltipTrigger>
                  <MarkTip mark={mark} name={name} />
                </Tooltip>
              );
            })}
          </div>

          <div className={cn("relative border-t border-dashed", LANE.pauses)}>
            {pauses.map((pause) => {
              const left = percent(pause.fromMs, totalMs);
              const width = Math.max(percent(pause.toMs, totalMs) - left, 0.4);
              return (
                <Tooltip key={`${pause.fromMs}-${pause.toMs}`}>
                  <TooltipTrigger asChild>
                    <div
                      data-testid="timeline-pause"
                      className="absolute inset-y-px flex items-center overflow-hidden rounded-sm border border-status-paused px-1 text-xs whitespace-nowrap text-foreground"
                      style={{ left: `${left}%`, width: `${width}%`, backgroundImage: PAUSE_HATCH }}
                    >
                      <span className="rounded-sm bg-card/80 px-1 leading-4">
                        {formatClock(pause.toMs - pause.fromMs)}
                      </span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p>
                      {t("timeline.pause", { from: formatClock(pause.fromMs), to: formatClock(pause.toMs) })}
                    </p>
                    {pause.lost.length > 0 && (
                      <p>{t("timeline.pauseLost", { sources: pause.lost.map(sourceLabel).join(", ") })}</p>
                    )}
                  </TooltipContent>
                </Tooltip>
              );
            })}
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

type AgendaItem =
  | { type: "mark"; key: string; startMs: number; endMs: number | null; mark: TimelineMark }
  | { type: "pause"; key: string; startMs: number; endMs: number; pause: TimelinePause };

/** Точка считается «текущей» ещё несколько секунд после своего момента. */
const POINT_ACTIVE_MS = 4_000;

/**
 * Ход интервью списком: этапы с отступами, комментарии и паузы по времени. Текущий момент плеера подсвечен,
 * щелчок по строке переходит к её началу.
 */
export function AgendaList({
  marks,
  pauses = [],
  timeMs = 0,
  onSeek,
}: {
  marks: TimelineMark[];
  pauses?: TimelinePause[];
  timeMs?: number;
  onSeek: (ms: number) => void;
}) {
  const t = useTranslations("results.marks");
  const items: AgendaItem[] = [
    ...marks.map((mark) => ({
      type: "mark" as const,
      key: mark.id,
      startMs: mark.startMs,
      endMs: mark.endMs,
      mark,
    })),
    ...pauses.map((pause) => ({
      type: "pause" as const,
      key: `pause-${pause.fromMs}`,
      startMs: pause.fromMs,
      endMs: pause.toMs,
      pause,
    })),
  ].sort((a, b) => a.startMs - b.startMs);

  if (items.length === 0) return <p className="p-3 text-sm text-muted-foreground">{t("empty")}</p>;

  return (
    <ul className="flex flex-col gap-0.5 p-2" data-testid="agenda">
      {items.map((item) => {
        const isRange = item.type === "pause" || item.mark.endMs !== null;
        const active = isRange
          ? timeMs >= item.startMs && timeMs < (item.endMs ?? item.startMs)
          : timeMs >= item.startMs && timeMs < item.startMs + POINT_ACTIVE_MS;
        if (item.type === "pause") {
          return (
            <li key={item.key}>
              <button
                type="button"
                onClick={() => onSeek(item.startMs)}
                aria-label={t("gotoPause")}
                aria-current={active ? "true" : undefined}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md border border-status-paused/40 bg-status-paused/10 px-2 py-1.5 text-left text-sm hover:bg-status-paused/20 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
                  active && "ring-2 ring-status-paused",
                )}
              >
                <Pause aria-hidden="true" className="size-4 shrink-0" />
                <span className="font-medium">{t("pause")}</span>
                <Timecode className="ml-auto text-xs text-muted-foreground">
                  {formatClock(item.startMs)} – {formatClock(item.endMs)}
                </Timecode>
              </button>
            </li>
          );
        }
        const mark = item.mark;
        const name = markName(mark, t("unnamed"));
        const isInterval = mark.endMs !== null;
        // Комментарий к этапу без названия: сам текст важнее названия этапа
        const commentOnly = !isInterval && !mark.label && Boolean(mark.comment);
        return (
          <li key={item.key} className={cn(mark.depth === 1 && "ml-4")}>
            <button
              type="button"
              onClick={() => onSeek(mark.startMs)}
              aria-label={t("goto", { name })}
              aria-current={active ? "true" : undefined}
              className={cn(
                "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
                active && "bg-accent ring-1 ring-primary",
              )}
            >
              {isInterval ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-1.5 h-3 w-1 shrink-0 rounded-full",
                    mark.depth === 1 ? "bg-primary" : "bg-primary/40",
                  )}
                />
              ) : (
                <Flag aria-hidden="true" className="mt-0.5 size-4 shrink-0 fill-current text-primary" />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span
                  className={cn(
                    mark.depth !== 1 && isInterval ? "font-semibold" : "font-medium",
                    "break-words",
                  )}
                >
                  {commentOnly ? mark.comment : shortName(mark, t("unnamed"))}
                </span>
                {!isInterval && mark.stage && (mark.label || commentOnly) ? (
                  <span className="text-xs text-muted-foreground">{t("inStage", { stage: mark.stage })}</span>
                ) : null}
                {!commentOnly && mark.comment && (
                  <span className="text-xs break-words text-muted-foreground">{mark.comment}</span>
                )}
              </span>
              <Timecode className="shrink-0 pt-0.5 text-xs text-muted-foreground">{markTime(mark)}</Timecode>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
