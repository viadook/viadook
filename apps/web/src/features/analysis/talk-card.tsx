"use client";

import { useTranslations } from "next-intl";
import type { ConversationStats } from "@/api/generated/types.gen";
import { formatClock } from "@/features/results/timeline";
import { seconds } from "./model";

/** Кто и сколько говорил: полоса «респондент / ведущий / тишина» и числа под ней. */
export function TalkCard({ stats }: { stats: ConversationStats }) {
  const t = useTranslations("analysis.talk");
  const total = Math.max(stats.respondent_talk_ms + stats.interviewer_talk_ms + stats.silence_ms, 1);
  const parts = [
    { key: "respondent", ms: stats.respondent_talk_ms, className: "bg-primary" },
    { key: "interviewer", ms: stats.interviewer_talk_ms, className: "bg-status-waiting/50" },
    { key: "silence", ms: stats.silence_ms, className: "bg-muted" },
  ] as const;
  if (stats.respondent_talk_ms + stats.interviewer_talk_ms === 0) {
    return <p className="text-sm text-muted-foreground">{t("noSpeech")}</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex h-3 w-full overflow-hidden rounded-full" role="img" aria-label={t("title")}>
        {parts.map((part) => (
          <div key={part.key} className={part.className} style={{ width: `${(part.ms / total) * 100}%` }} />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {parts.map((part) => (
          <li key={part.key} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={`size-2.5 rounded-full ${part.className}`} />
            {t(part.key)} <span className="font-mono tabular-nums">{formatClock(part.ms)}</span>
          </li>
        ))}
      </ul>
      <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
        <li>{t("turns", { respondent: stats.respondent_turns, interviewer: stats.interviewer_turns })}</li>
        {stats.answer_latency_median_ms !== null ? (
          <li>
            {t("latencyMedian", {
              median: seconds(stats.answer_latency_median_ms),
              p90: seconds(stats.answer_latency_p90_ms),
            })}
          </li>
        ) : null}
        <li>
          {t("interruptions", {
            interviewer: stats.interviewer_interruptions,
            respondent: stats.respondent_interruptions,
          })}
        </li>
        <li>{t("observed", { time: formatClock(stats.observed_ms) })}</li>
      </ul>
    </div>
  );
}
