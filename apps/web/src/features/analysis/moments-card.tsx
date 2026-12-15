"use client";

import { Check, HelpCircle, Play, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import type { InsightReport, Moment } from "@/api/generated/types.gen";
import { EmptyState } from "@/components/empty-state";
import { Timecode } from "@/components/timecode";
import { Button } from "@/components/ui/button";
import { formatClock } from "@/features/results/timeline";
import { cn } from "@/lib/utils";
import { momentsByScore } from "./model";
import { useSignalLines } from "./use-signal-text";

type Filter = "difficulty" | "positive" | "all";
type Verdict = "accepted" | "disputed" | "dismissed";
const PAGE = 8;

function loadVerdicts(storageKey: string): Record<string, Verdict> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, Verdict>) : {};
  } catch {
    return {};
  }
}

function MomentItem({
  moment,
  stage,
  verdict,
  onVerdict,
  onWatch,
}: {
  moment: Moment;
  stage: string | null;
  verdict: Verdict | undefined;
  onVerdict: (next: Verdict | undefined) => void;
  onWatch: (ms: number) => void;
}) {
  const t = useTranslations("analysis.moments");
  const signalLines = useSignalLines();
  const time = formatClock(moment.offset_ms);
  const toggle = (target: Verdict) => onVerdict(verdict === target ? undefined : target);
  const channelLabels = moment.modalities.map((m) => t(`modality.${m}`)).join(" · ");

  return (
    <li
      className={cn(
        "flex flex-col gap-2 border-b py-3 last:border-b-0 transition-opacity",
        verdict === "dismissed" && "opacity-55",
      )}
      data-testid="moment"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={cn(
            "mt-1.5 size-2.5 shrink-0 rounded-full",
            moment.polarity === "positive" ? "bg-status-live" : "bg-destructive",
          )}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <Timecode className="text-sm font-semibold text-foreground">{time}</Timecode>
            <span>{t(`level.${moment.level}`)}</span>
            {moment.modalities.length > 0 ? (
              <span
                className={cn(
                  "rounded-xs border px-1.5 py-0.5 text-[10px] font-medium",
                  moment.modalities.length >= 2
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
                    : "border-border bg-muted/50 text-muted-foreground",
                )}
              >
                {t("channels", { count: moment.modalities.length, list: channelLabels })}
              </span>
            ) : null}
            {stage ? <span className="truncate">· {stage}</span> : null}
            {moment.mark_ids.length > 0 ? (
              <span>· {t("marks", { count: moment.mark_ids.length })}</span>
            ) : null}
          </div>
          <ul className="mt-1 flex flex-col gap-0.5 text-sm">
            {signalLines(moment.signals).map((line) => (
              <li key={line}>{line}</li>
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
      {/* Проверка гипотезы системы исследователем (паттерн Accept / Disputed / Dismiss, Kuang et al., CHI 2026) */}
      <div className="ml-5 flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant={verdict === "accepted" ? "secondary" : "ghost"}
          className={cn(
            "h-6 px-2 text-[11px]",
            verdict === "accepted" &&
              "border border-emerald-500/50 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200",
          )}
          onClick={() => toggle("accepted")}
        >
          <Check aria-hidden="true" className="size-3" />
          {t("verify.accepted")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={verdict === "disputed" ? "secondary" : "ghost"}
          className={cn(
            "h-6 px-2 text-[11px]",
            verdict === "disputed" &&
              "border border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-200",
          )}
          onClick={() => toggle("disputed")}
        >
          <HelpCircle aria-hidden="true" className="size-3" />
          {t("verify.disputed")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={verdict === "dismissed" ? "secondary" : "ghost"}
          className="h-6 px-2 text-[11px] text-muted-foreground"
          onClick={() => toggle("dismissed")}
        >
          <X aria-hidden="true" className="size-3" />
          {t("verify.dismissed")}
        </Button>
      </div>
    </li>
  );
}

/** Моменты, которые стоит пересмотреть: по значимости, с согласованием каналов, цитатой и проверкой исследователем. */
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
  const storageKey = `ux-moment-verdicts:${report.interview_id}:${report.generated_at}`;
  const [filter, setFilter] = useState<Filter>("difficulty");
  const [limit, setLimit] = useState(PAGE);
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>(() => loadVerdicts(storageKey));

  useEffect(() => {
    setVerdicts(loadVerdicts(storageKey));
  }, [storageKey]);

  const setMomentVerdict = (momentId: string, next: Verdict | undefined) => {
    setVerdicts((prev) => {
      const updated = { ...prev };
      if (next === undefined) delete updated[momentId];
      else updated[momentId] = next;
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(updated));
      } catch {
        // localStorage может быть недоступен в приватном режиме
      }
      return updated;
    });
  };

  const moments = momentsByScore(report, filter);
  const shown = moments.slice(0, limit);
  const filters: Filter[] = ["difficulty", "positive", "all"];
  const reviewedCount = report.moments.filter((m) => verdicts[m.id] !== undefined).length;
  const acceptedCount = report.moments.filter((m) => verdicts[m.id] === "accepted").length;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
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
        {report.moments.length > 0 ? (
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {t("verify.progress", {
              reviewed: reviewedCount,
              total: report.moments.length,
              accepted: acceptedCount,
            })}
          </span>
        ) : null}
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
              verdict={verdicts[moment.id]}
              onVerdict={(next) => setMomentVerdict(moment.id, next)}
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
