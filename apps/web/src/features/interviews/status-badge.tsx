"use client";

import { useTranslations } from "next-intl";
import type { InterviewStatus } from "@/api/generated/types.gen";
import { StatusPill, type StatusTone } from "@/components/status-pill";

const TONE: Record<InterviewStatus, StatusTone> = {
  planned: "planned",
  waiting: "waiting",
  running: "live",
  paused: "paused",
  finished: "finished",
};

export function StatusBadge({ status, className }: { status: InterviewStatus; className?: string }) {
  const t = useTranslations("interviews.status");
  return (
    <StatusPill tone={TONE[status]} className={className}>
      {t(status)}
    </StatusPill>
  );
}
