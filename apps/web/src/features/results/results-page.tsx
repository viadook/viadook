"use client";

import { ChevronDown, Download, FileJson, FileSpreadsheet } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";
import type { InterviewDetail, ResultFileOut, ResultsOut } from "@/api/generated/types.gen";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { ErrorAlert, ListSkeleton } from "@/components/query-states";
import { Timecode } from "@/components/timecode";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useInterview } from "@/features/interviews/queries";
import { StatusBadge } from "@/features/interviews/status-badge";
import { useFormatDateTime } from "@/lib/use-format-date";
import { FilesTable } from "./files-table";
import { buildMarks, buildPauses, stageTitles } from "./marks";
import { resultUrls, useInterviewMarks, useResults } from "./queries";
import { SyncPlayer } from "./sync-player";
import { buildTracks, formatBytes, formatClock, timelineDuration, trackKey } from "./timeline";

function StatTile({
  label,
  value,
  hint,
  hintLabel,
  testId,
}: {
  label: string;
  value: string;
  hint?: string;
  hintLabel?: string;
  testId?: string;
}) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border bg-card px-4 py-3" data-testid={testId}>
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="flex items-baseline gap-1.5">
        <Timecode className="text-2xl leading-tight font-semibold">{value}</Timecode>
        {hint ? (
          <span className="text-sm text-muted-foreground" title={hintLabel}>
            {hint}
          </span>
        ) : null}
      </p>
    </div>
  );
}

function Header({ interview, results }: { interview: InterviewDetail; results: ResultsOut }) {
  const t = useTranslations("results");
  const formatDateTime = useFormatDateTime();
  const id = interview.id;
  const durationMs =
    results.started_at && results.ended_at
      ? new Date(results.ended_at).getTime() - new Date(results.started_at).getTime()
      : null;
  const description = [
    results.started_at ? t("header.startedAt", { date: formatDateTime(results.started_at) }) : null,
    interview.lead ? t("header.lead", { name: interview.lead.display_name }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <PageHeader
        title={t("title")}
        breadcrumbs={[
          { label: t("crumbs.clients"), href: "/clients" },
          { label: interview.client.name, href: `/clients/${interview.client.id}` },
          { label: interview.project.name, href: `/projects/${interview.project.id}` },
          { label: interview.title, href: `/interviews/${id}` },
        ]}
        badge={<StatusBadge status={results.status} />}
        description={description || undefined}
        actions={
          <>
            <Button asChild>
              <a href={resultUrls.archive(id)} download>
                <Download aria-hidden="true" />
                {t("downloads.zip")}
              </a>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">
                  {t("downloads.menu")}
                  <ChevronDown aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem asChild>
                  <a href={resultUrls.manifest(id)} download="manifest.json">
                    <FileJson aria-hidden="true" />
                    {t("downloads.manifest")}
                  </a>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a href={resultUrls.marksCsv(id)} download="marks.csv">
                    <FileSpreadsheet aria-hidden="true" />
                    {t("downloads.marks")}
                  </a>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      <section
        aria-label={t("summary.title")}
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
      >
        <StatTile
          testId="files-summary"
          label={t("summary.files")}
          value={String(results.track_file_count)}
          hint={`+${Math.max(results.total_download_count - results.track_file_count, 0)}`}
          hintLabel={t("summary.filesExtra")}
        />
        <StatTile label={t("summary.size")} value={formatBytes(results.total_size_bytes)} />
        <StatTile label={t("summary.duration")} value={durationMs !== null ? formatClock(durationMs) : "—"} />
        <StatTile label={t("summary.marks")} value={String(results.marks_count)} />
        <StatTile label={t("summary.pauses")} value={String(results.pauses.length)} />
      </section>
    </>
  );
}

function ResultsBody({ interview, results }: { interview: InterviewDetail; results: ResultsOut }) {
  const t = useTranslations("results");
  const marksQuery = useInterviewMarks(interview.id);
  const playerRef = useRef<HTMLDivElement>(null);
  const originIso = results.started_at;

  const tracks = useMemo(
    () => (originIso ? buildTracks(results.files, originIso) : []),
    [results.files, originIso],
  );
  const timelineMarks = useMemo(
    () => (originIso ? buildMarks(marksQuery.data ?? [], originIso, stageTitles(interview.stages)) : []),
    [marksQuery.data, originIso, interview.stages],
  );
  const totalMs = useMemo(
    () =>
      timelineDuration(
        results.started_at,
        results.ended_at,
        tracks,
        timelineMarks.map((mark) => mark.endMs ?? mark.startMs),
      ),
    [results.started_at, results.ended_at, tracks, timelineMarks],
  );
  const timelinePauses = useMemo(
    () => (originIso ? buildPauses(results.pauses, originIso, totalMs) : []),
    [results.pauses, originIso, totalMs],
  );

  const videoTracks = tracks.filter((track) => track.kind === "video");
  const audioTracks = tracks.filter((track) => track.kind === "audio");
  const [mainChoice, setMainChoice] = useState<string | null>(null);
  const [audioChoice, setAudioChoice] = useState<string | null>(null);
  const mainKey =
    mainChoice ?? videoTracks.find((track) => track.source === "camera")?.key ?? videoTracks[0]?.key ?? null;
  const audioKey = audioChoice ?? audioTracks[0]?.key ?? null;

  function watch(file: ResultFileOut) {
    const key = trackKey(file);
    if (file.kind === "audio") setAudioChoice(key);
    else setMainChoice(key);
    playerRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  const notFinished = results.status !== "finished";

  return (
    <>
      {notFinished && (
        <Alert>
          <AlertDescription>{t("notFinished")}</AlertDescription>
        </Alert>
      )}
      {results.files.length === 0 || results.track_file_count === 0 ? (
        <EmptyState text={originIso ? t("empty") : t("notStarted")} />
      ) : null}
      {results.files.length > 0 && (
        <>
          <Card ref={playerRef} data-testid="sync-player" className="scroll-mt-4">
            <CardHeader>
              <CardTitle role="heading" aria-level={2}>
                {t("player.title")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <SyncPlayer
                interviewId={interview.id}
                tracks={tracks}
                totalMs={totalMs}
                pauses={timelinePauses}
                marks={timelineMarks}
                mainKey={mainKey}
                onMainChange={setMainChoice}
                audioKey={audioKey}
                onAudioChange={setAudioChoice}
              />
            </CardContent>
          </Card>
          <FilesTable
            interviewId={interview.id}
            files={results.files}
            startedAt={results.started_at}
            onWatch={watch}
          />
        </>
      )}
    </>
  );
}

export function ResultsPage({ id }: { id: string }) {
  const interview = useInterview(id);
  const results = useResults(id);

  if (interview.isPending || results.isPending) return <ListSkeleton rows={6} />;
  if (interview.isError) return <ErrorAlert error={interview.error} onRetry={() => interview.refetch()} />;
  if (results.isError) return <ErrorAlert error={results.error} onRetry={() => results.refetch()} />;

  return (
    <div className="flex flex-col gap-4">
      <Header interview={interview.data} results={results.data} />
      <ResultsBody interview={interview.data} results={results.data} />
    </div>
  );
}
