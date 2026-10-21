"use client";

import { ChevronDown, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { ComponentScore, StageInsight } from "@/api/generated/types.gen";
import { Timecode } from "@/components/timecode";
import { Button } from "@/components/ui/button";
import { formatClock } from "@/features/results/timeline";
import { LevelPill, levelBarClass } from "./level-pill";
import { COMPONENT_KEYS, hasIndex, mainDrivers, percent, seconds, stageDepth, trustLevel } from "./model";

function ScoreBar({ value, className }: { value: number | null; className: string }) {
  return (
    <div className="h-1.5 w-full rounded-full bg-muted" aria-hidden="true">
      <div
        className={`h-full rounded-full ${className}`}
        style={{ width: `${Math.min(100, Math.max(0, value ?? 0))}%` }}
      />
    </div>
  );
}

function ComponentRow({ stage, score }: { stage: StageInsight; score: ComponentScore }) {
  const t = useTranslations("analysis");
  const detail = Object.entries(score.details).filter(([, value]) => value !== null);
  return (
    <li className="flex flex-col gap-1 py-2" data-testid={`component-${score.key}`}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium">{t(`component.${score.key}`)}</span>
        <span className="text-sm tabular-nums">
          {score.score === null ? (
            <span className="text-muted-foreground">{t("stages.noScore")}</span>
          ) : (
            Math.round(score.score)
          )}
        </span>
      </div>
      <ScoreBar value={score.score} className={levelBarClass(stage.level)} />
      <p className="text-xs text-muted-foreground">{t(`componentHint.${score.key}`)}</p>
      {score.score !== null && detail.length > 0 ? (
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-xs">
          {detail.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted-foreground">
                {t.has(`detail.${name}`) ? t(`detail.${name}`) : name}
              </dt>
              <dd className="font-mono tabular-nums">{String(value)}</dd>
            </div>
          ))}
          <div className="contents">
            <dt className="text-muted-foreground">
              {t("stages.confidence", { percent: percent(score.coverage) })}
            </dt>
            <dd />
          </div>
        </dl>
      ) : null}
    </li>
  );
}

/** Одна строка «почему такое число»: что в основном дало индекс и насколько ему доверять; без индекса — причина. */
function StageExplain({ stage }: { stage: StageInsight }) {
  const t = useTranslations("analysis.stages");
  if (!hasIndex(stage)) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="stage-explain">
        {t(stage.insufficient_data ? "noDataShort" : "noDataBaseline")}
      </p>
    );
  }
  const [first, second] = mainDrivers(stage);
  const drivers = !first
    ? t("noDrivers")
    : second
      ? t("drivers2", { first: t(`driver.${first}`), second: t(`driver.${second}`) })
      : t("drivers1", { first: t(`driver.${first}`) });
  return (
    <p className="text-xs text-muted-foreground" data-testid="stage-explain">
      {drivers} · {t(`trust.${trustLevel(stage.confidence)}`)}
    </p>
  );
}

function StageRow({ stage, onWatch }: { stage: StageInsight; onWatch: (ms: number) => void }) {
  const t = useTranslations("analysis");
  const [open, setOpen] = useState(false);
  const name = stage.path.at(-1) ?? "";
  const scored = hasIndex(stage);
  const conv = stage.conversation;
  const byKey = new Map(stage.components.map((c) => [c.key, c]));
  const time = formatClock(stage.offset_ms);
  return (
    <li className="border-b last:border-b-0" data-testid="stage-row">
      <div className="flex items-center gap-3 py-3" style={{ paddingLeft: `${stageDepth(stage) * 1.25}rem` }}>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-expanded={open}
          aria-label={t(open ? "stages.collapse" : "stages.expand", { name })}
          onClick={() => setOpen(!open)}
        >
          {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        </Button>
        <div className="min-w-0 flex-1">
          <button
            type="button"
            className="block max-w-full truncate rounded-sm text-left text-sm font-medium outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
            aria-label={t("stages.watchLabel", { name, time })}
            onClick={() => onWatch(stage.offset_ms)}
          >
            {name}
          </button>
          <p className="text-xs text-muted-foreground">
            <Timecode>{time}</Timecode> · {t("stages.moments", { count: stage.moment_ids.length })}
          </p>
          <StageExplain stage={stage} />
        </div>
        <div className="flex w-36 shrink-0 flex-col gap-1 sm:w-44">
          {scored ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-base font-semibold tabular-nums" data-testid="stage-index">
                  {Math.round(stage.index)}
                </span>
                <LevelPill level={stage.level} />
              </div>
              <ScoreBar value={stage.index} className={levelBarClass(stage.level)} />
            </>
          ) : (
            <span className="text-xs text-muted-foreground">{t("stages.noData")}</span>
          )}
        </div>
      </div>
      {open ? (
        <div className="grid gap-x-8 gap-y-3 pb-4 pl-9 md:grid-cols-2">
          <ul className="divide-y">
            {COMPONENT_KEYS.map((key) => {
              const score = byKey.get(key);
              return score ? <ComponentRow key={key} stage={stage} score={score} /> : null;
            })}
          </ul>
          <dl className="grid h-fit grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{t("stages.duration")}</dt>
            <dd className="font-mono tabular-nums">{formatClock(stage.duration_ms)}</dd>
            <dt className="text-muted-foreground">{t("stages.talk")}</dt>
            <dd className="tabular-nums">{percent(conv.respondent_share)}</dd>
            <dt className="text-muted-foreground">{t("stages.latency")}</dt>
            <dd className="tabular-nums">
              {conv.answer_latency_median_ms === null ? "—" : `${seconds(conv.answer_latency_median_ms)} с`}
            </dd>
            <dt className="text-muted-foreground">{t("stages.slow")}</dt>
            <dd className="tabular-nums">{conv.slow_answers}</dd>
            {scored ? (
              <dd className="col-span-2 text-xs text-muted-foreground">{t("stages.trustHint")}</dd>
            ) : null}
          </dl>
        </div>
      ) : null}
    </li>
  );
}

/** Этапы сценария с индексом затруднений; строка раскрывается до составляющих и исходных чисел. */
export function StagesCard({ stages, onWatch }: { stages: StageInsight[]; onWatch: (ms: number) => void }) {
  return (
    <ul>
      {stages.map((stage) => (
        <StageRow key={stage.stage_id} stage={stage} onWatch={onWatch} />
      ))}
    </ul>
  );
}
