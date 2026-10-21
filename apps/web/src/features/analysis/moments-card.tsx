"use client";

import { Play } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { InsightReport, Moment } from "@/api/generated/types.gen";
import { EmptyState } from "@/components/empty-state";
import { Timecode } from "@/components/timecode";
import { Button } from "@/components/ui/button";
import { formatClock } from "@/features/results/timeline";
import { cn } from "@/lib/utils";
import { momentsByScore } from "./model";
import { useSignalText } from "./use-signal-text";

type Filter = "difficulty" | "positive" | "all";
const PAGE = 8;

function MomentItem({
  moment,
  stage,
  onWatch,
}: {
  moment: Moment;
  stage: string | null;
  onWatch: (ms: number) => void;
}) {
  const t = useTranslations("analysis.moments");
  const signalText = useSignalText();
  const time = formatClock(moment.offset_ms);
  return (
    <li className="flex flex-col gap-2 border-b py-3 last:border-b-0" data-testid="moment">
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={cn(
            "mt-1.5 size-2.5 shrink-0 rounded-full",
            moment.polarity === "positive" ? "bg-status-live" : "bg-destructive",
          )}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
            <Timecode className="text-sm font-semibold text-foreground">{time}</Timecode>
            <span>{t(`level.${moment.level}`)}</span>
            {stage ? <span className="truncate">· {stage}</span> : null}
            {moment.mark_ids.length > 0 ? (
              <span>· {t("marks", { count: moment.mark_ids.length })}</span>
            ) : null}
          </div>
          <ul className="mt-1 flex flex-col gap-0.5 text-sm">
            {moment.signals.map((signal) => (
              <li key={`${signal.kind}-${signal.offset_ms}`}>{signalText(signal)}</li>
            ))}
          </ul>
        </div>
        <Button
          variant="outline"
          size="sm"
          aria-label={t("watchLabel", { time })}
          onClick={() => onWatch(moment.offset_ms)}
        >
          <Play aria-hidden="true" />
          {t("watch")}
        </Button>
      </div>
      {moment.interviewer_question || moment.respondent_quote ? (
        <dl className="ml-5 grid gap-1 rounded-md bg-muted/50 p-2 text-sm">
          {moment.interviewer_question ? (
            <div>
              <dt className="inline text-xs text-muted-foreground">{t("question")}: </dt>
              <dd className="inline">{moment.interviewer_question}</dd>
            </div>
          ) : null}
          {moment.respondent_quote ? (
            <div>
              <dt className="inline text-xs text-muted-foreground">{t("quote")}: </dt>
              <dd className="inline">{moment.respondent_quote}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </li>
  );
}

/** Моменты, которые стоит пересмотреть: по значимости, с причиной, вопросом ведущего и цитатой. */
export function MomentsCard({
  report,
  stageTitles,
  onWatch,
}: {
  report: InsightReport;
  stageTitles: Map<string, string>;
  onWatch: (ms: number) => void;
}) {
  const t = useTranslations("analysis.moments");
  const [filter, setFilter] = useState<Filter>("difficulty");
  const [limit, setLimit] = useState(PAGE);
  const moments = momentsByScore(report, filter);
  const shown = moments.slice(0, limit);
  const filters: Filter[] = ["difficulty", "positive", "all"];
  return (
    <div className="flex flex-col gap-2">
      <div role="radiogroup" aria-label={t("filter")} className="flex gap-1">
        {filters.map((key) => (
          <Button
            key={key}
            role="radio"
            aria-checked={filter === key}
            variant={filter === key ? "secondary" : "ghost"}
            size="sm"
            onClick={() => {
              setFilter(key);
              setLimit(PAGE);
            }}
          >
            {t(key)}
          </Button>
        ))}
      </div>
      {shown.length === 0 ? (
        <EmptyState text={t("empty")} />
      ) : (
        <ul>
          {shown.map((moment) => (
            <MomentItem
              key={moment.id}
              moment={moment}
              stage={moment.stage_id ? (stageTitles.get(moment.stage_id) ?? null) : null}
              onWatch={onWatch}
            />
          ))}
        </ul>
      )}
      {moments.length > shown.length ? (
        <Button variant="outline" size="sm" className="self-start" onClick={() => setLimit(limit + PAGE)}>
          {t("more", { count: Math.min(PAGE, moments.length - shown.length) })}
        </Button>
      ) : null}
    </div>
  );
}
