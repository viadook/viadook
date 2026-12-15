"use client";

import { useTranslations } from "next-intl";
import { useId } from "react";
import type { InsightReport, Moment } from "@/api/generated/types.gen";
import { formatClock } from "@/features/results/timeline";
import { cn } from "@/lib/utils";
import { hasIndex, seriesPaths, stageTitle } from "./model";
import { STAGE_BAND_STYLES } from "./tracks";
import { useSignalText } from "./use-signal-text";

const WIDTH = 1000;
const HEIGHT = 100;

/**
 * График сводного уровня затруднений по времени интервью. Полосы — этапы, точки — моменты для просмотра
 * (кнопки с подписью, доступны с клавиатуры). Щелчок по графику открывает запись в этом месте.
 */
export function DifficultyChart({
  report,
  moments,
  onWatch,
}: {
  report: InsightReport;
  moments: Moment[];
  onWatch: (ms: number) => void;
}) {
  const t = useTranslations("analysis.chart");
  const tAnalysis = useTranslations("analysis");
  const signalText = useSignalText();
  const descriptionId = useId();
  const total = Math.max(report.duration_ms, 1);
  const { line, area } = seriesPaths(report.series.difficulty, WIDTH, HEIGHT);
  const pct = (ms: number) => `${Math.min(100, Math.max(0, (ms / total) * 100))}%`;
  // Только верхний уровень этапов в полосах: подэтапы рисуют границы, а не отдельные подписи
  const bands = report.stages.filter((stage) => stage.path.length === 1);

  return (
    <div className="flex flex-col gap-2">
      {/* Текстовая замена графика для экранных дикторов: индекс и уровень каждого этапа */}
      <ul id={descriptionId} className="sr-only" data-testid="chart-description">
        {report.stages.map((stage) => (
          <li key={stage.stage_id}>
            {hasIndex(stage)
              ? tAnalysis("stages.chartRow", {
                  name: stageTitle(stage),
                  index: Math.round(stage.index),
                  level: tAnalysis(`level.${stage.level}`),
                })
              : tAnalysis("stages.chartRowNoData", { name: stageTitle(stage) })}
          </li>
        ))}
      </ul>
      <div className="relative h-32 w-full rounded-md border bg-card">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={t("label")}
          aria-describedby={descriptionId}
          className="absolute inset-0 size-full"
        >
          {bands.map((stage, i) => {
            const style = STAGE_BAND_STYLES[i % STAGE_BAND_STYLES.length];
            const x = (stage.offset_ms / total) * WIDTH;
            const w = Math.max(((stage.end_offset_ms - stage.offset_ms) / total) * WIDTH, 0);
            return (
              <g key={stage.stage_id}>
                <rect x={x} width={w} y={0} height={HEIGHT} fill={style.bg} />
                {i > 0 ? (
                  <line x1={x} y1={0} x2={x} y2={HEIGHT} stroke={style.border} strokeWidth={1} />
                ) : null}
              </g>
            );
          })}
          <path d={area} className="fill-primary/15" />
          <path
            d={line}
            className="fill-none stroke-primary"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <button
          type="button"
          aria-label={t("label")}
          tabIndex={-1}
          className="absolute inset-0 cursor-pointer"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            if (rect.width > 0) onWatch(((event.clientX - rect.left) / rect.width) * total);
          }}
        />
        {moments.map((moment) => (
          <button
            key={moment.id}
            type="button"
            data-testid="chart-moment"
            title={moment.signals[0] ? signalText(moment.signals[0]) : undefined}
            aria-label={t("momentLabel", {
              time: formatClock(moment.offset_ms),
              summary: moment.signals[0] ? signalText(moment.signals[0]) : "",
            })}
            onClick={() => onWatch(moment.offset_ms)}
            style={{ left: pct(moment.offset_ms) }}
            className={cn(
              "absolute top-1.5 size-3.5 -translate-x-1/2 rounded-full border-2 border-card outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
              moment.polarity === "positive" ? "bg-status-live" : "bg-destructive",
              // Слабые моменты меньше, а не прозрачнее: прозрачность съедает контраст точки с фоном
              moment.level === "strong" ? "size-4" : moment.level === "weak" ? "size-3" : "",
            )}
          />
        ))}
      </div>
      <div className="relative h-5 text-xs text-muted-foreground" aria-hidden="true">
        {bands.map((stage) => (
          <span
            key={stage.stage_id}
            className="absolute truncate"
            style={{
              left: pct(stage.offset_ms),
              width: `calc(${pct(stage.end_offset_ms - stage.offset_ms)} - 0.25rem)`,
            }}
            title={stageTitle(stage)}
          >
            {stageTitle(stage)}
          </span>
        ))}
      </div>
    </div>
  );
}
