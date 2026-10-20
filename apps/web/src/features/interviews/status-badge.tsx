"use client";

import { useTranslations } from "next-intl";
import type { InterviewStatus } from "@/api/generated/types.gen";
import { cn } from "@/lib/utils";

/** Плашка статуса: мягкий фон и точка по токенам `--status-*` (DESIGN.md). */
const STYLE: Record<InterviewStatus, { pill: string; dot: string }> = {
  planned: {
    pill: "bg-status-planned-soft text-muted-foreground border-border",
    dot: "border border-status-planned",
  },
  waiting: { pill: "bg-status-waiting-soft text-foreground border-transparent", dot: "bg-status-waiting" },
  running: { pill: "bg-status-live-soft text-foreground border-transparent", dot: "bg-status-live" },
  paused: { pill: "bg-status-paused-soft text-foreground border-transparent", dot: "bg-status-paused" },
  finished: {
    pill: "bg-status-finished-soft text-muted-foreground border-transparent",
    dot: "bg-status-finished",
  },
};

export function StatusBadge({ status, className }: { status: InterviewStatus; className?: string }) {
  const t = useTranslations("interviews.status");
  const style = STYLE[status];
  return (
    <span
      className={cn(
        "inline-flex w-fit items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap",
        style.pill,
        className,
      )}
    >
      <span aria-hidden="true" className={cn("size-2 rounded-full", style.dot)} />
      {t(status)}
    </span>
  );
}
