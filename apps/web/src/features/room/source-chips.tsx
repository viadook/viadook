"use client";

import { useTranslations } from "next-intl";
import type { SourceOut, SourceState } from "@/api/generated/types.gen";
import { lossReasonKey } from "@/features/livekit/reasons";
import { cn } from "@/lib/utils";

const DOT: Record<SourceState, string> = {
  live: "bg-status-live",
  lost: "bg-destructive",
  absent: "bg-status-waiting",
};

/** Причина потери источника по серверному коду (с учётом источника для «выключил камеру/экран»). */
export function useReasonText() {
  const t = useTranslations("room.reason");
  return (item: Pick<SourceOut, "source" | "reason">) =>
    t(lossReasonKey(item.reason), { source: item.source });
}

/** Чип источника: состояние только по данным сервера. */
export function SourceChip({ source, compact = false }: { source: SourceOut; compact?: boolean }) {
  const t = useTranslations("room");
  const reasonText = useReasonText();
  const showReason = source.state === "lost";
  return (
    <span
      data-testid={compact ? `tile-chip-${source.source}` : `source-chip-${source.source}`}
      data-state={source.state}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs",
        compact && "border-0 p-0",
      )}
    >
      <span aria-hidden="true" className={cn("size-2 rounded-full", DOT[source.state])} />
      {compact ? null : <span className="font-medium">{t(`sourceName.${source.source}`)}</span>}
      <span className={cn(source.state === "lost" ? "text-destructive" : "text-muted-foreground")}>
        {t(`sourceState.${source.state}`)}
        {showReason ? ` · ${reasonText(source)}` : ""}
      </span>
    </span>
  );
}

export function SourceChips({ sources }: { sources: SourceOut[] }) {
  const t = useTranslations("room");
  return (
    <section aria-label={t("sourcesTitle")} className="flex flex-wrap items-center gap-2">
      <h2 className="text-sm font-medium">{t("sourcesTitle")}</h2>
      {sources.map((source) => (
        <SourceChip key={`${source.device}:${source.source}`} source={source} />
      ))}
    </section>
  );
}
