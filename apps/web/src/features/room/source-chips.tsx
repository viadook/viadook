"use client";

import { useTranslations } from "next-intl";
import type { SourceOut, SourceState } from "@/api/generated/types.gen";
import { SourceIcon } from "@/components/source-icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { lossReasonKey } from "@/features/livekit/reasons";
import { cn } from "@/lib/utils";

const DOT: Record<SourceState, string> = {
  live: "bg-status-live",
  lost: "bg-destructive",
  absent: "bg-status-waiting",
};

const CHIP: Record<SourceState, string> = {
  live: "border-transparent bg-status-live-soft",
  lost: "border-destructive/40 bg-destructive/10",
  absent: "border-border bg-card",
};

/** Причина потери источника по серверному коду (с учётом источника для «выключил камеру/экран»). */
export function useReasonText() {
  const t = useTranslations("room.reason");
  return (item: Pick<SourceOut, "source" | "reason">) =>
    t(lossReasonKey(item.reason), { source: item.source });
}

/** Чип источника респондента в верхней панели: состояние только по данным сервера. */
export function SourceChip({ source }: { source: SourceOut }) {
  const t = useTranslations("room");
  const reasonText = useReasonText();
  const name = t(`sourceName.${source.source}`);
  const stateText = t(`sourceState.${source.state}`);
  const detail = source.state === "lost" ? `${stateText}: ${reasonText(source)}` : stateText;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid={`source-chip-${source.source}`}
          data-state={source.state}
          aria-label={`${name}: ${detail}`}
          className={cn(
            "inline-flex h-8 items-center gap-2 rounded-full border px-2.5 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 xl:px-3",
            CHIP[source.state],
          )}
        >
          <SourceIcon source={source.source} />
          <span className="hidden xl:inline">{name}</span>
          <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", DOT[source.state])} />
        </button>
      </TooltipTrigger>
      <TooltipContent>{detail}</TooltipContent>
    </Tooltip>
  );
}

export function SourceChips({ sources }: { sources: SourceOut[] }) {
  const t = useTranslations("room");
  return (
    <section aria-label={t("sourcesTitle")} className="flex items-center gap-2">
      {sources.map((source) => (
        <SourceChip key={`${source.device}:${source.source}`} source={source} />
      ))}
    </section>
  );
}
