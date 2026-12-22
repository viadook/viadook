"use client";

import { useTranslations } from "next-intl";
import type { MediaStateOut, ResultFileOut, VoiceSignalOut } from "@/api/generated/types.gen";
import { formatClock, percent } from "./timeline";

type Props = {
  totalMs: number;
  timeMs: number;
  startedAt: string | null;
  mediaStates: MediaStateOut[];
  voiceSignals: VoiceSignalOut[];
  files: ResultFileOut[];
  onSeek: (ms: number) => void;
};

type Segment = { start: number; end: number; value: number };

function microphoneSegments(
  events: MediaStateOut[],
  participant: "interviewer" | "respondent",
  startedAt: string,
  totalMs: number,
): Segment[] {
  const sorted = events
    .filter((event) => event.participant === participant)
    .map((event) => ({ at: Date.parse(event.at) - Date.parse(startedAt), on: !event.muted }))
    .filter((event) => Number.isFinite(event.at) && event.at >= 0)
    .sort((a, b) => a.at - b.at);
  return sorted.map((event, index) => ({
    start: Math.min(totalMs, event.at),
    end: Math.min(totalMs, sorted[index + 1]?.at ?? totalMs),
    value: event.on ? 1 : 0,
  })).filter((segment) => segment.end > segment.start);
}

export function ActivityTimeline({
  totalMs,
  timeMs,
  startedAt,
  mediaStates,
  voiceSignals,
  files,
  onSeek,
}: Props) {
  const t = useTranslations("results.activity");
  const roles = new Map(files.map((file) => [file.id, file.role]));
  const rows = [
    {
      key: "interviewer-mic",
      label: t("interviewerMic"),
      kind: "mic" as const,
      role: "interviewer" as const,
    },
    {
      key: "respondent-mic",
      label: t("respondentMic"),
      kind: "mic" as const,
      role: "respondent" as const,
    },
    {
      key: "interviewer-voice",
      label: t("interviewerVoice"),
      kind: "voice" as const,
      role: "interviewer" as const,
    },
    {
      key: "respondent-voice",
      label: t("respondentVoice"),
      kind: "voice" as const,
      role: "respondent" as const,
    },
  ];
  const visibleRows = rows.filter((row) =>
    row.kind === "mic"
      ? mediaStates.length > 0
      : voiceSignals.some((signal) => roles.get(signal.track_id) === row.role && signal.speech_active > 0.05),
  );
  if (visibleRows.length === 0) return null;

  return (
    <section className="flex flex-col gap-1.5 rounded-md border bg-card p-2" aria-label={t("title")} data-testid="activity-timeline">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium">{t("title")}</p>
        <p className="text-xs text-muted-foreground">{t("legend")}</p>
      </div>
      {visibleRows.map((row) => {
        const segments: Segment[] =
          row.kind === "mic"
            ? startedAt
              ? microphoneSegments(mediaStates, row.role, startedAt, totalMs)
              : []
            : voiceSignals
                .filter((signal) => roles.get(signal.track_id) === row.role)
                .map((signal) => ({
                  start: signal.offset_ms,
                  end: signal.end_offset_ms,
                  value: signal.speech_active,
                }))
                .filter((segment) => segment.value > 0.05 && segment.end > 0 && segment.start < totalMs);
        return (
          <div key={row.key} className="grid grid-cols-[116px_minmax(0,1fr)] items-center gap-2">
            <span className="truncate text-[11px] text-muted-foreground">{row.label}</span>
            <div className="relative h-5 overflow-hidden rounded-sm bg-muted/70">
              {segments.map((segment, index) => {
                const left = percent(Math.max(0, segment.start), totalMs);
                const width = Math.max(percent(Math.min(totalMs, segment.end), totalMs) - left, 0.15);
                const active = row.kind === "mic" ? segment.value > 0 : segment.value > 0.05;
                return (
                  <button
                    key={`${row.key}-${segment.start}-${index}`}
                    type="button"
                    title={`${row.label}: ${row.kind === "mic" ? (active ? t("on") : t("off")) : `${Math.round(segment.value * 100)}%`} · ${formatClock(segment.start)}`}
                    onClick={() => onSeek(Math.max(0, segment.start))}
                    className={`absolute inset-y-0 rounded-[2px] ${
                      row.kind === "mic" ? (active ? "bg-emerald-500" : "bg-rose-400") : "bg-sky-500"
                    }`}
                    style={{
                      left: `${left}%`,
                      width: `${width}%`,
                      opacity: row.kind === "voice" ? Math.max(0.18, Math.min(1, segment.value)) : 1,
                    }}
                    aria-label={`${row.label}, ${formatClock(segment.start)}`}
                  />
                );
              })}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-foreground/70"
                style={{ left: `${percent(timeMs, totalMs)}%` }}
              />
            </div>
          </div>
        );
      })}
      <div className="grid grid-cols-[116px_minmax(0,1fr)] gap-2">
        <span />
        <div className="flex justify-between text-[10px] text-muted-foreground">
          <span>00:00</span>
          <span>{formatClock(totalMs / 2)}</span>
          <span>{formatClock(totalMs)}</span>
        </div>
      </div>
    </section>
  );
}
