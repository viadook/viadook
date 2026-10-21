"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import type { Transcript } from "@/api/generated/types.gen";
import { EmptyState } from "@/components/empty-state";
import { ErrorAlert, ListSkeleton } from "@/components/query-states";
import { Timecode } from "@/components/timecode";
import { Button } from "@/components/ui/button";
import { formatClock } from "@/features/results/timeline";
import { cn } from "@/lib/utils";
import { highlight, troubleSegments } from "./model";
import { useAnalysisTranscript } from "./queries";

const KIND_CLASS = {
  confusion: "bg-destructive/15",
  frustration: "bg-status-paused-soft",
  positive: "bg-status-live-soft",
} as const;

function Segments({
  transcript,
  onlyTrouble,
  onWatch,
}: {
  transcript: Transcript;
  onlyTrouble: boolean;
  onWatch: (ms: number) => void;
}) {
  const t = useTranslations("analysis.transcript");
  const list = useMemo(
    () => (onlyTrouble ? troubleSegments(transcript.segments) : transcript.segments),
    [transcript.segments, onlyTrouble],
  );
  if (list.length === 0) return <EmptyState text={onlyTrouble ? t("noTrouble") : t("empty")} />;
  return (
    <ol className="flex max-h-[32rem] flex-col gap-2 overflow-y-auto pr-1">
      {list.map((segment) => (
        <li
          key={`${segment.track_id}-${segment.offset_ms}`}
          className="grid grid-cols-[4.5rem_1fr] gap-3 text-sm"
        >
          <button
            type="button"
            aria-label={t("goto", { time: formatClock(segment.offset_ms) })}
            onClick={() => onWatch(segment.offset_ms)}
            className="h-fit text-left hover:underline"
          >
            <Timecode>{formatClock(segment.offset_ms)}</Timecode>
          </button>
          <p className={cn(segment.speaker === "interviewer" && "text-muted-foreground")}>
            <span className="mr-1.5 text-xs font-medium text-muted-foreground">
              {t(segment.speaker === "respondent" ? "respondent" : "interviewer")}:
            </span>
            {highlight(segment.text, segment.hits ?? []).map((piece, i) =>
              piece.kind ? (
                <mark
                  // biome-ignore lint/suspicious/noArrayIndexKey: куски текста статичны
                  key={i}
                  title={t(`kind.${piece.kind}`)}
                  className={cn("rounded-sm px-0.5 text-foreground", KIND_CLASS[piece.kind])}
                >
                  {piece.text}
                </mark>
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: куски текста статичны
                <span key={i}>{piece.text}</span>
              ),
            )}
          </p>
        </li>
      ))}
    </ol>
  );
}

/** Расшифровка с подсветкой фраз; по умолчанию только то, где респондент затруднялся. */
export function TranscriptCard({
  interviewId,
  runId,
  available,
  onWatch,
}: {
  interviewId: string;
  runId: string | null;
  available: boolean;
  onWatch: (ms: number) => void;
}) {
  const t = useTranslations("analysis.transcript");
  const query = useAnalysisTranscript(interviewId, runId, available);
  const [onlyTrouble, setOnlyTrouble] = useState(true);
  if (!available) return <EmptyState text={t("empty")} />;
  if (query.isPending) return <ListSkeleton rows={3} />;
  if (query.isError) return <ErrorAlert error={query.error} onRetry={() => query.refetch()} />;
  if (query.data === null) return <EmptyState text={t("empty")} />;
  return (
    <div className="flex flex-col gap-3">
      <div role="radiogroup" aria-label={t("filter")} className="flex gap-1">
        {[true, false].map((value) => (
          <Button
            key={String(value)}
            role="radio"
            aria-checked={onlyTrouble === value}
            variant={onlyTrouble === value ? "secondary" : "ghost"}
            size="sm"
            onClick={() => setOnlyTrouble(value)}
          >
            {t(value ? "onlyTrouble" : "all")}
          </Button>
        ))}
      </div>
      <Segments transcript={query.data} onlyTrouble={onlyTrouble} onWatch={onWatch} />
      <p className="text-xs text-muted-foreground">{t("disclaimer")}</p>
    </div>
  );
}
