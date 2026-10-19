"use client";

import { Download } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";
import type { InterviewDetail, ResultFileOut, ResultsOut } from "@/api/generated/types.gen";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { ErrorAlert, ListSkeleton } from "@/components/query-states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useInterview } from "@/features/interviews/queries";
import { StatusBadge } from "@/features/interviews/status-badge";
import { useFormatDateTime } from "@/lib/use-format-date";
import { FilesTable } from "./files-table";
import { buildMarks, buildPauses, stageTitles } from "./marks";
import { resultUrls, useInterviewMarks, useResults } from "./queries";
import { SyncPlayer } from "./sync-player";
import { buildTracks, formatBytes, formatClock, timelineDuration, trackKey } from "./timeline";

function Header({ interview, results }: { interview: InterviewDetail; results: ResultsOut }) {
  const t = useTranslations("results");
  const formatDateTime = useFormatDateTime();
  const id = interview.id;
  const durationMs =
    results.started_at && results.ended_at
      ? new Date(results.ended_at).getTime() - new Date(results.started_at).getTime()
      : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <Link href={`/interviews/${id}`} className="text-sm text-muted-foreground hover:underline">
          {t("back")}
        </Link>
        <PageHeader title={interview.title} />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
          <StatusBadge status={results.status} />
          <span>
            <Link href={`/clients/${interview.client.id}`} className="hover:underline">
              {interview.client.name}
            </Link>
            {" → "}
            <Link href={`/projects/${interview.project.id}`} className="hover:underline">
              {interview.project.name}
            </Link>
          </span>
          {results.started_at && (
            <span>{t("header.startedAt", { date: formatDateTime(results.started_at) })}</span>
          )}
          {durationMs !== null && <span>{t("header.duration", { duration: formatClock(durationMs) })}</span>}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle role="heading" aria-level={2}>
            {t("summary.title")}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <p data-testid="files-summary">
            {t("summary.files", { tracks: results.track_file_count, total: results.total_download_count })}
          </p>
          <p className="flex flex-wrap gap-x-4 text-muted-foreground">
            <span>{t("summary.size", { size: formatBytes(results.total_size_bytes) })}</span>
            <span>{t("summary.marks", { count: results.marks_count })}</span>
            <span>{t("summary.pauses", { count: results.pauses.length })}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button asChild>
              <a href={resultUrls.archive(id)} download>
                <Download aria-hidden="true" />
                {t("downloads.zip")}
              </a>
            </Button>
            <Button asChild variant="outline">
              <a href={resultUrls.manifest(id)} download="manifest.json">
                <Download aria-hidden="true" />
                {t("downloads.manifest")}
              </a>
            </Button>
            <Button asChild variant="outline">
              <a href={resultUrls.marksCsv(id)} download="marks.csv">
                <Download aria-hidden="true" />
                {t("downloads.marks")}
              </a>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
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
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <Header interview={interview.data} results={results.data} />
      <ResultsBody interview={interview.data} results={results.data} />
    </div>
  );
}
