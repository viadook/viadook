"use client";

import { ChevronDown, ChevronRight, Download, SlidersHorizontal, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import type { InsightReport, Moment, StageInsight, TranscriptSegment } from "@/api/generated/types.gen";
import { Button } from "@/components/ui/button";
import { formatClock } from "@/features/results/timeline";
import { cn } from "@/lib/utils";
import { stageTitle } from "./model";
import {
  EVENT_COLORS,
  formatAxisTick,
  formatTrackValue,
  getTrackValues,
  hasAnyFinite,
  multimodalTranscriptJson,
  normalizedPaths,
  PRESET_KEYS,
  type PresetKey,
  STAGE_BAND_STYLES,
  stageAtSecond,
  TRACK_CATALOG,
  TRACK_GROUPS,
  type TrackDef,
  type TrackGroup,
  trackBounds,
  trackMedian,
  tracksCsv,
  transcriptAtSecond,
} from "./tracks";

const WIDTH = 1000;
const ROW_HEIGHT = 46;
const ZOOM_LEVELS = [1, 2, 4, 8] as const;

function timeTicks(totalMs: number, zoom: number): number[] {
  const totalS = Math.ceil(totalMs / 1000);
  const targetCount = Math.max(5, Math.min(40, Math.round(6 * zoom)));
  const rawStep = totalS / targetCount;
  const niceSteps = [5, 10, 15, 20, 30, 60, 120, 300, 600];
  const step = niceSteps.find((s) => s >= rawStep) ?? 600;
  const ticks: number[] = [];
  for (let s = 0; s <= totalS; s += step) {
    ticks.push(s * 1000);
  }
  if (ticks[ticks.length - 1] !== totalMs && totalMs - (ticks[ticks.length - 1] ?? 0) > step * 400) {
    ticks.push(totalMs);
  }
  return ticks;
}

function downloadTracksCsv(report: InsightReport, transcript: TranscriptSegment[]) {
  const url = URL.createObjectURL(
    new Blob([tracksCsv(report, transcript)], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "analysis-tracks.csv";
  link.click();
  URL.revokeObjectURL(url);
}

function downloadMultimodalTranscript(report: InsightReport, transcript: TranscriptSegment[]) {
  const url = URL.createObjectURL(
    new Blob([multimodalTranscriptJson(report, transcript)], { type: "application/json;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "multimodal-transcript.json";
  link.click();
  URL.revokeObjectURL(url);
}

function StageAndMomentBackgrounds({
  bands,
  subStages,
  pauses,
  moments,
  totalMs,
  height,
  showGrid = false,
}: {
  bands: StageInsight[];
  subStages: StageInsight[];
  pauses: Array<[number, number]>;
  moments: Moment[];
  totalMs: number;
  height: number;
  showGrid?: boolean;
}) {
  return (
    <>
      {bands.map((stage, i) => {
        const style = STAGE_BAND_STYLES[i % STAGE_BAND_STYLES.length];
        const x = (stage.offset_ms / totalMs) * WIDTH;
        const w = Math.max(((stage.end_offset_ms - stage.offset_ms) / totalMs) * WIDTH, 0);
        return (
          <g key={stage.stage_id}>
            <rect x={x} y={0} width={w} height={height} fill={style.bg} />
            {i > 0 ? <line x1={x} y1={0} x2={x} y2={height} stroke={style.border} strokeWidth={1} /> : null}
          </g>
        );
      })}
      {subStages.map((stage) => {
        const x = (stage.offset_ms / totalMs) * WIDTH;
        return (
          <line
            key={`sub-${stage.stage_id}`}
            x1={x}
            y1={0}
            x2={x}
            y2={height}
            stroke="currentColor"
            strokeOpacity={0.18}
            strokeDasharray="3 3"
            strokeWidth={1}
          />
        );
      })}
      {pauses.map(([startS, endS]) => {
        const x = ((startS * 1000) / totalMs) * WIDTH;
        const w = Math.max((((endS - startS) * 1000) / totalMs) * WIDTH, 2);
        return (
          <rect
            key={`pause-${startS}`}
            x={x}
            y={0}
            width={w}
            height={height}
            fill="rgba(148, 163, 184, 0.25)"
          />
        );
      })}
      {/* Вертикальные полосы автоматически найденных моментов сквозь все дорожки */}
      {moments.map((m) => {
        const x = (m.offset_ms / totalMs) * WIDTH;
        const w = Math.max(((m.end_offset_ms - m.offset_ms) / totalMs) * WIDTH, 3);
        const isDiff = m.polarity === "difficulty";
        return (
          <g key={`mom-${m.id}`}>
            <rect
              x={x}
              y={0}
              width={w}
              height={height}
              fill={isDiff ? "rgba(239, 68, 68, 0.11)" : "rgba(16, 185, 129, 0.11)"}
            />
            <line
              x1={x}
              y1={0}
              x2={x}
              y2={height}
              stroke={isDiff ? "rgba(220, 38, 38, 0.45)" : "rgba(5, 150, 105, 0.45)"}
              strokeDasharray="2 2"
              strokeWidth={1}
            />
            <line
              x1={x + w}
              y1={0}
              x2={x + w}
              y2={height}
              stroke={isDiff ? "rgba(220, 38, 38, 0.45)" : "rgba(5, 150, 105, 0.45)"}
              strokeDasharray="2 2"
              strokeWidth={1}
            />
          </g>
        );
      })}
      {showGrid ? (
        <>
          <line
            x1={0}
            y1={height * 0.25}
            x2={WIDTH}
            y2={height * 0.25}
            stroke="currentColor"
            strokeOpacity={0.08}
            strokeDasharray="2 3"
            strokeWidth={1}
          />
          <line
            x1={0}
            y1={height * 0.5}
            x2={WIDTH}
            y2={height * 0.5}
            stroke="currentColor"
            strokeOpacity={0.1}
            strokeDasharray="2 3"
            strokeWidth={1}
          />
          <line
            x1={0}
            y1={height * 0.75}
            x2={WIDTH}
            y2={height * 0.75}
            stroke="currentColor"
            strokeOpacity={0.08}
            strokeDasharray="2 3"
            strokeWidth={1}
          />
        </>
      ) : null}
    </>
  );
}

function TrackPlot({
  def,
  values,
  events,
  totalMs,
  min,
  max,
  median,
}: {
  def: TrackDef;
  values: Array<number | null>;
  events: Array<{ key: string; ms: number }>;
  totalMs: number;
  min: number;
  max: number;
  median: number | null;
}) {
  const n = values.length;
  const paths = useMemo(
    () => (def.kind === "line" ? normalizedPaths(values, min, max, WIDTH, ROW_HEIGHT, median) : null),
    [def.kind, values, min, max, median],
  );
  const barsPath = useMemo(() => {
    if (def.kind === "line" || n === 0) return "";
    const stepW = WIDTH / n;
    let d = "";
    for (let i = 0; i < n; i++) {
      const v = values[i];
      if (v === null || !Number.isFinite(v)) continue;
      if (def.kind === "binary" || def.kind === "ratio") {
        if (v <= 0.01) continue;
        const x = (i / n) * WIDTH;
        const w = Math.max(stepW + 0.4, 1.5);
        const h = def.kind === "binary" ? ROW_HEIGHT - 16 : Math.max(3, Math.min(1, v) * (ROW_HEIGHT - 10));
        const y = def.kind === "binary" ? 8 : ROW_HEIGHT - 4 - h;
        d += `M${x.toFixed(1)} ${y.toFixed(1)}h${w.toFixed(1)}v${h.toFixed(1)}h${(-w).toFixed(1)}Z`;
      } else if (v > 0) {
        const cx = ((i + 0.5) / n) * WIDTH;
        const w = Math.max(stepW * 0.7, 3);
        const t = Math.min(1, Math.max(0.15, (v - min) / Math.max(max - min, 1)));
        const h = t * (ROW_HEIGHT - 10);
        const x = cx - w / 2;
        const y = ROW_HEIGHT - 4 - h;
        d += `M${x.toFixed(1)} ${y.toFixed(1)}h${w.toFixed(1)}v${h.toFixed(1)}h${(-w).toFixed(1)}Z`;
      }
    }
    return d;
  }, [def.kind, values, n, min, max]);

  return (
    <>
      {def.kind === "line" && paths ? (
        <>
          <path d={paths.area} fill={def.color} fillOpacity={0.14} />
          {paths.baselineY !== null ? (
            <line
              x1={0}
              y1={paths.baselineY}
              x2={WIDTH}
              y2={paths.baselineY}
              stroke="#334155"
              strokeOpacity={0.6}
              strokeDasharray="4 3"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          <path
            d={paths.line}
            fill="none"
            stroke={def.color}
            strokeWidth={1.65}
            vectorEffect="non-scaling-stroke"
          />
        </>
      ) : barsPath ? (
        <path
          d={barsPath}
          fill={def.color}
          fillOpacity={def.kind === "binary" ? 0.72 : def.kind === "impulse" ? 0.85 : 0.78}
        />
      ) : null}
      {events.map((ev) => {
        const cx = (ev.ms / totalMs) * WIDTH;
        return (
          <circle
            key={`${ev.key}-${ev.ms}`}
            cx={cx}
            cy={8}
            r={3.2}
            fill={EVENT_COLORS[ev.key] ?? def.color}
            stroke="white"
            strokeWidth={1}
          />
        );
      })}
    </>
  );
}

/**
 * Научная бихейвиорограмма: дорожки сгруппированы по 4 когнитивным конструктам (Стопор, Дезориентация,
 * Напряжение, Диалог), оснащены шкалой Y, пунктирной линией собственной медианы и полосами найденных моментов.
 */
export function Behaviorogram({
  report,
  transcript = [],
  onWatch,
}: {
  report: InsightReport;
  transcript?: TranscriptSegment[];
  onWatch: (ms: number) => void;
}) {
  const t = useTranslations("analysis.tracks");
  const totalMs = Math.max(report.duration_ms, 1000);
  const totalSeconds = Math.max(report.series.difficulty.length, Math.ceil(totalMs / 1000));

  const [preset, setPreset] = useState<PresetKey>("overview");
  const [selected, setSelected] = useState<Set<string>>(() => new Set(PRESET_KEYS.overview));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<TrackGroup>>(() => new Set(["quality"]));
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  const [zoom, setZoom] = useState<number>(2);

  const bands = useMemo(() => report.stages.filter((s) => s.path.length === 1), [report.stages]);
  const subStages = useMemo(() => report.stages.filter((s) => s.path.length > 1), [report.stages]);
  const moments = useMemo(() => report.moments.slice(0, 20), [report.moments]);

  const pauses = useMemo(() => {
    const raw = report.series.tracks?.interview_pause;
    if (!raw) return [] as Array<[number, number]>;
    const spans: Array<[number, number]> = [];
    let start = -1;
    for (let i = 0; i < raw.length; i++) {
      const isPause = (raw[i] ?? 0) >= 0.5;
      if (isPause && start < 0) start = i;
      if (!isPause && start >= 0) {
        spans.push([start, i]);
        start = -1;
      }
    }
    if (start >= 0) spans.push([start, raw.length]);
    return spans;
  }, [report.series.tracks]);

  const trackStats = useMemo(() => {
    const map = new Map<
      string,
      {
        values: Array<number | null> | null;
        hasData: boolean;
        min: number;
        max: number;
        median: number | null;
      }
    >();
    for (const def of TRACK_CATALOG) {
      const values = getTrackValues(report, def.key);
      const hasData = hasAnyFinite(values);
      const bounds = values && hasData ? trackBounds(values, def) : { min: 0, max: 1 };
      const med = values && hasData && def.kind === "line" ? trackMedian(values) : null;
      map.set(def.key, { values, hasData, min: bounds.min, max: bounds.max, median: med });
    }
    return map;
  }, [report]);

  const availableCount = useMemo(
    () => TRACK_CATALOG.filter((def) => trackStats.get(def.key)?.hasData).length,
    [trackStats],
  );

  const visibleByGroup = useMemo(() => {
    return TRACK_GROUPS.map((group) => ({
      group,
      tracks: TRACK_CATALOG.filter((def) => def.group === group && selected.has(def.key)),
    })).filter((g) => g.tracks.length > 0);
  }, [selected]);

  const applyPreset = (key: PresetKey) => {
    setPreset(key);
    setSelected(new Set(PRESET_KEYS[key]));
    if (key === "all") {
      setCollapsedGroups(new Set());
    }
  };

  const toggleTrack = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleGroupCollapse = (group: TrackGroup) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  };

  const handlePointerMove = (event: React.MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const sec = Math.min(totalSeconds - 1, Math.max(0, Math.floor((ratio * totalMs) / 1000)));
    setHoverSec(sec);
  };

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    onWatch(Math.round(ratio * totalMs));
  };

  const hoverStage = hoverSec !== null ? stageAtSecond(report.stages, hoverSec) : null;
  const hoverTranscript = useMemo(
    () => (hoverSec !== null ? transcriptAtSecond(transcript, hoverSec) : []),
    [transcript, hoverSec],
  );
  const hoverPct = hoverSec !== null ? `${Math.min(100, ((hoverSec * 1000 + 500) / totalMs) * 100)}%` : null;
  const hasInterviewerTranscript = useMemo(
    () => transcript.some((seg) => seg.speaker === "interviewer"),
    [transcript],
  );
  const transcriptHeight = hasInterviewerTranscript ? 68 : 44;
  const ticks = useMemo(() => timeTicks(totalMs, zoom), [totalMs, zoom]);
  const timelineMinWidth = Math.round(900 * zoom);
  const zoomIdx = ZOOM_LEVELS.indexOf(zoom as (typeof ZOOM_LEVELS)[number]);

  const presets: PresetKey[] = ["overview", "bottleneck", "disorientation", "strain", "dialogue", "all"];

  return (
    <div className="flex flex-col gap-3" data-testid="behaviorogram">
      {/* Панель пресетов (по когнитивным конструктам), масштаба и экспорта */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <fieldset className="flex flex-wrap items-center gap-1.5 border-0 p-0" aria-label={t("presetsLabel")}>
          {presets.map((key) => (
            <Button
              key={key}
              type="button"
              size="sm"
              variant={preset === key ? "default" : "outline"}
              onClick={() => applyPreset(key)}
            >
              {t(`preset.${key}`)}
            </Button>
          ))}
        </fieldset>
        <div className="flex flex-wrap items-center gap-2">
          <fieldset
            className="flex items-center gap-1 rounded-md border bg-background p-0.5"
            aria-label={t("zoomLabel")}
          >
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-1.5"
              disabled={zoomIdx <= 0}
              aria-label={t("zoomOut")}
              onClick={() => setZoom(ZOOM_LEVELS[Math.max(0, zoomIdx - 1)])}
            >
              <ZoomOut aria-hidden="true" className="size-3.5" />
            </Button>
            {ZOOM_LEVELS.map((z) => (
              <Button
                key={z}
                type="button"
                size="sm"
                variant={zoom === z ? "secondary" : "ghost"}
                className="h-7 px-2 font-mono text-xs"
                onClick={() => setZoom(z)}
              >
                {z}×
              </Button>
            ))}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-1.5"
              disabled={zoomIdx >= ZOOM_LEVELS.length - 1}
              aria-label={t("zoomIn")}
              onClick={() => setZoom(ZOOM_LEVELS[Math.min(ZOOM_LEVELS.length - 1, zoomIdx + 1)])}
            >
              <ZoomIn aria-hidden="true" className="size-3.5" />
            </Button>
          </fieldset>
          <Button
            type="button"
            size="sm"
            variant={pickerOpen ? "secondary" : "outline"}
            onClick={() => setPickerOpen((open) => !open)}
          >
            <SlidersHorizontal aria-hidden="true" className="size-3.5" />
            {t("customize", { selected: selected.size, available: availableCount })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => downloadTracksCsv(report, transcript)}
          >
            <Download aria-hidden="true" className="size-3.5" />
            {t("csv")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => downloadMultimodalTranscript(report, transcript)}
          >
            <Download aria-hidden="true" className="size-3.5" />
            {t("llmJson")}
          </Button>
        </div>
      </div>

      {/* Конструктор дорожек (по 4 когнитивным конструктам + служебные) */}
      {pickerOpen ? (
        <div className="grid gap-3 rounded-md border bg-muted/30 p-3 sm:grid-cols-2 lg:grid-cols-3">
          {TRACK_GROUPS.map((group) => (
            <div key={group} className="flex flex-col gap-1.5">
              <p className="text-xs font-semibold text-muted-foreground">{t(`group.${group}`)}</p>
              {TRACK_CATALOG.filter((d) => d.group === group).map((def) => {
                const hasData = trackStats.get(def.key)?.hasData ?? false;
                return (
                  <label
                    key={def.key}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 text-xs",
                      !hasData && "text-muted-foreground/70",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(def.key)}
                      onChange={() => toggleTrack(def.key)}
                      className="size-3.5 accent-primary"
                    />
                    <span
                      className="inline-block size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: def.color }}
                    />
                    <span className="truncate">{t(`name.${def.key}`)}</span>
                    {!hasData ? (
                      <span className="ml-auto text-[10px] opacity-70">{t("noDataShort")}</span>
                    ) : null}
                  </label>
                );
              })}
            </div>
          ))}
        </div>
      ) : null}

      {/* Строка состояния курсора + легенда нормы и моментов */}
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md border bg-muted/20 px-3 py-1.5 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {hoverSec !== null ? (
            <>
              <span className="font-mono font-semibold tabular-nums">{formatClock(hoverSec * 1000)}</span>
              {hoverStage ? (
                <span className="rounded bg-background px-1.5 py-0.5 font-medium shadow-2xs">
                  {stageTitle(hoverStage)}
                </span>
              ) : null}
              {hoverTranscript.length > 0 ? (
                <span className="truncate font-medium text-foreground">
                  {hoverTranscript
                    .map(
                      (seg) =>
                        `${seg.speaker === "respondent" ? t("speakerRespondent") : t("speakerInterviewer")}: «${seg.text}»`,
                    )
                    .join(" · ")}
                </span>
              ) : (
                <span className="text-muted-foreground">{t("clickHint")}</span>
              )}
            </>
          ) : (
            <span className="text-muted-foreground">{t("hoverHint")}</span>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-4 border-t border-dashed border-slate-600" />
            {t("legendBaseline")}
          </span>
          {moments.length > 0 ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2.5 rounded-xs border border-red-500/50 bg-red-500/15" />
              {t("legendMoment")}
            </span>
          ) : null}
        </div>
      </div>

      {/* Единая таблица-таймлайн */}
      <div className="overflow-x-auto rounded-md border bg-card">
        <div style={{ minWidth: `${220 + timelineMinWidth}px` }}>
          {/* Верхняя линейка шагов сценария */}
          <div className="grid grid-cols-[220px_1fr] border-b bg-muted/20">
            <div className="sticky left-0 z-20 flex items-center border-r bg-card px-3 py-1.5 text-xs font-medium text-muted-foreground">
              {t("stagesBar")}
            </div>
            <div className="relative h-8 w-full overflow-hidden">
              {bands.length > 0 ? (
                bands.map((stage, i) => {
                  const style = STAGE_BAND_STYLES[i % STAGE_BAND_STYLES.length];
                  const left = `${(stage.offset_ms / totalMs) * 100}%`;
                  const width = `${Math.max(((stage.end_offset_ms - stage.offset_ms) / totalMs) * 100, 0)}%`;
                  return (
                    <button
                      key={stage.stage_id}
                      type="button"
                      title={`${stageTitle(stage)} (${formatClock(stage.offset_ms)}–${formatClock(stage.end_offset_ms)})`}
                      onClick={() => onWatch(stage.offset_ms)}
                      style={{
                        left,
                        width,
                        backgroundColor: style.header,
                        borderLeft: i > 0 ? `1px solid ${style.border}` : undefined,
                      }}
                      className="absolute inset-y-0 flex items-center truncate px-2 text-left text-[11px] font-medium hover:brightness-95"
                    >
                      <span className="truncate">{stageTitle(stage)}</span>
                    </button>
                  );
                })
              ) : (
                <div className="flex h-full items-center px-3 text-[11px] text-muted-foreground">
                  {t("noStages")}
                </div>
              )}
              {hoverPct ? (
                <div
                  className="pointer-events-none absolute inset-y-0 w-px bg-foreground/70"
                  style={{ left: hoverPct }}
                />
              ) : null}
            </div>
          </div>

          {/* Полоса найденных системой моментов (связь вывода системы с дорожками ниже) */}
          {moments.length > 0 ? (
            <div className="grid grid-cols-[220px_1fr] border-b bg-muted/10">
              <div className="sticky left-0 z-20 flex items-center border-r bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
                {t("momentsBar")}
              </div>
              <div className="relative h-7 w-full overflow-hidden">
                {moments.map((m, idx) => {
                  const left = `${Math.min(100, (m.offset_ms / totalMs) * 100)}%`;
                  const width = `${Math.max(((m.end_offset_ms - m.offset_ms) / totalMs) * 100, 1.2)}%`;
                  const isDiff = m.polarity === "difficulty";
                  return (
                    <button
                      key={m.id}
                      type="button"
                      title={`#${idx + 1} (${formatClock(m.offset_ms)}–${formatClock(m.end_offset_ms)})`}
                      onClick={() => onWatch(m.offset_ms)}
                      style={{ left, width }}
                      className={cn(
                        "absolute top-1 flex h-5 items-center justify-center overflow-hidden rounded-xs border px-1.5 text-[10px] font-semibold hover:brightness-95",
                        isDiff
                          ? "border-red-500/50 bg-red-500/15 text-red-800 dark:text-red-200"
                          : "border-emerald-500/50 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200",
                      )}
                    >
                      <span className="truncate">
                        {t("momentBadge", { n: idx + 1, time: formatClock(m.offset_ms) })}
                      </span>
                    </button>
                  );
                })}
                {hoverPct ? (
                  <div
                    className="pointer-events-none absolute inset-y-0 w-px bg-foreground/70"
                    style={{ left: hoverPct }}
                  />
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Дорожка транскрибации по таймлайну */}
          <div className="grid grid-cols-[220px_1fr] border-b">
            <div className="sticky left-0 z-20 flex flex-col justify-center gap-0.5 border-r bg-card px-3 py-1 text-xs">
              <span className="font-medium">{t("transcriptRow")}</span>
              {transcript.length > 0 ? (
                <span className="flex items-center gap-2 text-[10px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block size-2 rounded-xs bg-blue-500/80" />
                    {t("speakerRespondent")}
                  </span>
                  {hasInterviewerTranscript ? (
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block size-2 rounded-xs bg-violet-500/80" />
                      {t("speakerInterviewer")}
                    </span>
                  ) : null}
                </span>
              ) : (
                <span className="text-[10px] text-muted-foreground">{t("noDataShort")}</span>
              )}
            </div>
            <div className="relative overflow-hidden select-none" style={{ height: transcriptHeight }}>
              <svg
                viewBox={`0 0 ${WIDTH} ${transcriptHeight}`}
                preserveAspectRatio="none"
                className="pointer-events-none absolute inset-0 size-full"
                aria-hidden="true"
              >
                <StageAndMomentBackgrounds
                  bands={bands}
                  subStages={subStages}
                  pauses={pauses}
                  moments={moments}
                  totalMs={totalMs}
                  height={transcriptHeight}
                />
              </svg>
              {transcript.length > 0 ? (
                transcript.map((seg) => {
                  const left = `${Math.min(100, (seg.offset_ms / totalMs) * 100)}%`;
                  const width = `${Math.max(((seg.end_offset_ms - seg.offset_ms) / totalMs) * 100, 0.6)}%`;
                  const isRes = seg.speaker === "respondent";
                  const hasTrouble = (seg.hits ?? []).some((h) => h.kind !== "positive");
                  const top = hasInterviewerTranscript ? (isRes ? 5 : 37) : 7;
                  const speakerName = isRes ? t("speakerRespondent") : t("speakerInterviewer");
                  return (
                    <button
                      key={`${seg.track_id}-${seg.offset_ms}-${seg.end_offset_ms}`}
                      type="button"
                      title={`[${formatClock(seg.offset_ms)}] ${speakerName}: ${seg.text}`}
                      onMouseEnter={() => setHoverSec(Math.floor(seg.offset_ms / 1000))}
                      onMouseLeave={() => setHoverSec(null)}
                      onClick={() => onWatch(seg.offset_ms)}
                      style={{ left, width, top }}
                      className={cn(
                        "absolute flex h-7 items-center overflow-hidden rounded-xs border px-1.5 text-left text-[11px] leading-none transition-colors hover:z-10 hover:brightness-95",
                        isRes
                          ? "border-blue-500/40 bg-blue-500/18 text-blue-950 dark:text-blue-100"
                          : "border-violet-500/40 bg-violet-500/18 text-violet-950 dark:text-violet-100",
                        hasTrouble && "border-l-2 border-l-rose-600",
                      )}
                    >
                      <span className="truncate">{seg.text}</span>
                    </button>
                  );
                })
              ) : (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[11px] text-muted-foreground/70">
                  {t("noData")}
                </div>
              )}
              {hoverPct ? (
                <div
                  className="pointer-events-none absolute inset-y-0 w-px bg-foreground/60"
                  style={{ left: hoverPct }}
                />
              ) : null}
            </div>
          </div>

          {/* 4 когнитивных конструкта + служебная группа */}
          {visibleByGroup.map(({ group, tracks }) => {
            const collapsed = collapsedGroups.has(group);
            return (
              <div key={group} className="border-b last:border-b-0">
                <button
                  type="button"
                  onClick={() => toggleGroupCollapse(group)}
                  className="flex w-full items-center bg-muted/40 text-left hover:bg-muted/60"
                >
                  <span className="sticky left-0 z-20 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 bg-muted/95 px-3 py-1.5">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-foreground/90">
                      {collapsed ? (
                        <ChevronRight aria-hidden="true" className="size-3.5" />
                      ) : (
                        <ChevronDown aria-hidden="true" className="size-3.5" />
                      )}
                      {t(`group.${group}`)}
                    </span>
                    <span className="text-[11px] font-normal text-muted-foreground">
                      {t(`groupHint.${group}`)}
                    </span>
                  </span>
                </button>
                {collapsed
                  ? null
                  : tracks.map((def) => {
                      const stat = trackStats.get(def.key);
                      const values = stat?.values ?? null;
                      const hasData = stat?.hasData ?? false;
                      const min = stat?.min ?? 0;
                      const max = stat?.max ?? 1;
                      const median = stat?.median ?? null;
                      const hoveredVal = hoverSec !== null && values ? (values[hoverSec] ?? null) : null;
                      const evList = (def.eventKeys ?? []).flatMap((ek) =>
                        (report.series.events?.[ek] ?? []).map((ms) => ({ key: ek, ms })),
                      );
                      return (
                        <div key={def.key} className="grid grid-cols-[220px_1fr] border-t border-border/50">
                          <div className="sticky left-0 z-20 flex items-center justify-between gap-2 border-r bg-card px-3 py-1 text-xs">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                className="inline-block size-2 shrink-0 rounded-full"
                                style={{ backgroundColor: def.color }}
                              />
                              <span className="truncate" title={t(`hint.${def.key}`)}>
                                {t(`name.${def.key}`)}
                              </span>
                            </span>
                            <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                              {hoverSec !== null
                                ? formatTrackValue(hoveredVal, def, t("on"), t("off"))
                                : !hasData
                                  ? t("noDataShort")
                                  : ""}
                            </span>
                          </div>
                          <div className="relative select-none" style={{ height: ROW_HEIGHT }}>
                            <svg
                              viewBox={`0 0 ${WIDTH} ${ROW_HEIGHT}`}
                              preserveAspectRatio="none"
                              className="pointer-events-none absolute inset-0 size-full"
                              aria-hidden="true"
                            >
                              <StageAndMomentBackgrounds
                                bands={bands}
                                subStages={subStages}
                                pauses={pauses}
                                moments={moments}
                                totalMs={totalMs}
                                height={ROW_HEIGHT}
                                showGrid
                              />
                              {values && hasData ? (
                                <TrackPlot
                                  def={def}
                                  values={values}
                                  events={evList}
                                  totalMs={totalMs}
                                  min={min}
                                  max={max}
                                  median={median}
                                />
                              ) : null}
                            </svg>
                            {/* Числовая шкала Y (min / max) справа поверх дорожки */}
                            {hasData && def.kind !== "binary" ? (
                              <div className="pointer-events-none sticky right-0 ml-auto flex h-full w-fit flex-col justify-between px-1.5 py-0.5 text-right font-mono text-[9px] leading-none text-muted-foreground/85 tabular-nums">
                                <span className="rounded-xs bg-card/80 px-0.5">
                                  {formatAxisTick(max, def)}
                                </span>
                                <span className="rounded-xs bg-card/80 px-0.5">
                                  {formatAxisTick(min, def)}
                                </span>
                              </div>
                            ) : null}
                            <button
                              type="button"
                              aria-label={t(`name.${def.key}`)}
                              className="absolute inset-0 cursor-pointer"
                              onMouseMove={handlePointerMove}
                              onMouseLeave={() => setHoverSec(null)}
                              onClick={handleClick}
                            />
                            {!hasData ? (
                              <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[11px] text-muted-foreground/70">
                                {t("noData")}
                              </div>
                            ) : null}
                            {hoverPct ? (
                              <div
                                className="pointer-events-none absolute inset-y-0 w-px bg-foreground/60"
                                style={{ left: hoverPct }}
                              />
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
              </div>
            );
          })}

          {/* Нижняя шкала времени */}
          <div className="grid grid-cols-[220px_1fr] border-t bg-muted/15 text-[10px] text-muted-foreground">
            <div className="sticky left-0 z-20 border-r bg-card px-3 py-1">{t("timeAxis")}</div>
            <div className="relative h-6 font-mono tabular-nums">
              {ticks.map((ms) => {
                const pct = Math.min(100, (ms / totalMs) * 100);
                return (
                  <span
                    key={ms}
                    style={{ left: `${pct}%` }}
                    className={cn(
                      "absolute top-1/2 -translate-y-1/2 whitespace-nowrap",
                      pct === 0 ? "translate-x-1" : pct >= 99 ? "-translate-x-full pr-1" : "-translate-x-1/2",
                    )}
                  >
                    {formatClock(ms)}
                  </span>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
