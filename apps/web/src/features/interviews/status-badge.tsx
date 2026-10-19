"use client";

import { useTranslations } from "next-intl";
import type { InterviewStatus } from "@/api/generated/types.gen";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/** Цвет точки по токенам `--status-*` (DESIGN.md); «запланировано» — только контур. */
const DOT: Record<InterviewStatus, string | null> = {
  planned: null,
  waiting: "bg-status-waiting",
  running: "bg-status-live",
  paused: "bg-status-paused",
  finished: "bg-status-finished",
};

export function StatusBadge({ status }: { status: InterviewStatus }) {
  const t = useTranslations("interviews.status");
  const dot = DOT[status];
  return (
    <Badge variant="outline" className="gap-1.5">
      {dot ? (
        <span aria-hidden="true" className={cn("size-2 rounded-full", dot)} />
      ) : (
        <span aria-hidden="true" className="size-2 rounded-full border border-muted-foreground" />
      )}
      {t(status)}
    </Badge>
  );
}
