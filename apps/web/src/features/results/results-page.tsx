"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronDown, Download, FileJson, FileSpreadsheet } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import type { InterviewDetail, ResultFileOut, ResultsOut } from "@/api/generated/types.gen";
import { EmptyState } from "@/components/empty-state";
import { LineTabsList, LineTabsTrigger } from "@/components/line-tabs";
import { ErrorAlert, ListSkeleton } from "@/components/query-states";
import { Timecode } from "@/components/timecode";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AnalysisView } from "@/features/analysis/analysis-view";
import { useInterview } from "@/features/interviews/queries";
import { useAnalysis } from "@/features/analysis/queries";
import { StatusBadge } from "@/features/interviews/status-badge";
import { interviewerTransport } from "@/features/recording/transports";
import { useLocalRecording } from "@/features/recording/use-local-recording";
import { useFormatDateTime } from "@/lib/use-format-date";
import { FilesList } from "./files-table";
import { buildMarks, buildPauses, stageDepths, stageTitles } from "./marks";
import { AgendaList } from "./marks-timeline";
import { resultsKey, resultUrls, useInterviewMarks, useResults, useVoiceSignals } from "./queries";
import { SyncPlayer } from "./sync-player";
import { buildTracks, formatBytes, formatClock, timelineDuration, trackKey } from "./timeline";

/** За сколько до момента из анализа начинать просмотр. */
const LEAD_IN_MS = 3000;

function Stat({
  label,
  value,
  hint,
  testId,
}: {
  label: string;
  value: string;
  hint?: string;
  testId?: string;
}) {
  return (
    <div className="flex items-baseline gap-1.5" data-testid={testId}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="flex items-baseline gap-1">
        <Timecode className="text-sm font-semibold">{value}</Timecode>
        {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      </dd>
    </div>
  );
}

/** Узкая шапка: куда вернуться, что за интервью, главные цифры и скачивание — всё в одну-две строки. */
function Header({ interview, results }: { interview: InterviewDetail; results: ResultsOut }) {
  const t = useTranslations("results");
  const formatDateTime = useFormatDateTime();
  const id = interview.id;
  const durationMs =
    results.started_at && results.ended_at
      ? new Date(results.ended_at).getTime() - new Date(results.started_at).getTime()
      : null;
  const context = [
    interview.client.name,
    interview.project.name,
    interview.title,
    results.started_at ? formatDateTime(results.started_at) : null,
    interview.lead ? t("header.lead", { name: interview.lead.display_name }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-card px-4 py-2">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link href={`/interviews/${id}`}>
          <ArrowLeft aria-hidden="true" />
          {t("back")}
        </Link>
      </Button>
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex items-center gap-2">
          <h1 className="text-base font-semibold">{t("title")}</h1>
          <StatusBadge status={results.status} />
        </div>
        <p className="truncate text-xs text-muted-foreground" title={context}>
          {context}
        </p>
      </div>
      <dl aria-label={t("summary.title")} className="hidden flex-wrap items-baseline gap-x-4 gap-y-1 md:flex">
        <Stat
          testId="files-summary"
          label={t("summary.files")}
          value={String(results.track_file_count)}
          hint={`+${Math.max(results.total_download_count - results.track_file_count, 0)}`}
        />
        <Stat label={t("summary.size")} value={formatBytes(results.total_size_bytes)} />
        <Stat label={t("summary.duration")} value={durationMs !== null ? formatClock(durationMs) : "—"} />
        <Stat label={t("summary.marks")} value={String(results.marks_count)} />
        <Stat label={t("summary.pauses")} value={String(results.pauses.length)} />
      </dl>
      <div className="flex items-center gap-2">
        <Button asChild size="sm">
          <a href={resultUrls.archive(id)} download>
            <Download aria-hidden="true" />
            {t("downloads.zip")}
          </a>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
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
      </div>
    </header>
  );
}

/** Недосланная запись с компьютера интервьюера (страницу закрыли до конца загрузки) докачивается здесь. */
function useDeviceUploadNotice(interviewId: string, finished: boolean) {
  const queryClient = useQueryClient();
  const transport = useMemo(() => interviewerTransport(interviewId), [interviewId]);
  const local = useLocalRecording({
    room: null,
    sources: [],
    recording: false,
    finished,
    scope: `interviewer:${interviewId}`,
    transport,
  });
  const wasBusy = useRef(false);
  useEffect(() => {
    // Новые файлы появились на сервере: обновляем список
    if (wasBusy.current && !local.busy)
      void queryClient.invalidateQueries({ queryKey: [...resultsKey, interviewId] });
    wasBusy.current = local.busy;
  }, [local.busy, queryClient, interviewId]);
  return local;
}

function ResultsBody({ interview, results }: { interview: InterviewDetail; results: ResultsOut }) {
  const t = useTranslations("results");
  const upload = useDeviceUploadNotice(interview.id, results.status === "finished");
  const marksQuery = useInterviewMarks(interview.id);
  const analysisStatus = useAnalysis(interview.id);
  const voiceQuery = useVoiceSignals(interview.id, analysisStatus.data?.report_run_id ?? null);
  const originIso = results.started_at;

  const tracks = useMemo(
    () => (originIso ? buildTracks(results.files, originIso) : []),
    [results.files, originIso],
  );
  const timelineMarks = useMemo(
    () =>
      originIso
        ? buildMarks(
            marksQuery.data ?? [],
            originIso,
            stageTitles(interview.stages),
            stageDepths(interview.stages),
          )
        : [],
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
  // По умолчанию слышно все голоса сразу; каждый можно выключить
  const [audioChoice, setAudioChoice] = useState<string[] | null>(null);
  const mainKey =
    mainChoice ?? videoTracks.find((track) => track.source === "camera")?.key ?? videoTracks[0]?.key ?? null;
  const audioKeys = audioChoice ?? audioTracks.map((track) => track.key);

  function toggleAudio(key: string) {
    setAudioChoice(audioKeys.includes(key) ? audioKeys.filter((k) => k !== key) : [...audioKeys, key]);
  }

  function watch(file: ResultFileOut) {
    const key = trackKey(file);
    if (file.kind === "audio") {
      if (!audioKeys.includes(key)) setAudioChoice([...audioKeys, key]);
    } else {
      setMainChoice(key);
    }
  }

  const [view, setView] = useState<"record" | "analysis">("record");
  const [seekRequest, setSeekRequest] = useState<{ ms: number; nonce: number } | null>(null);
  /** Открыть запись чуть раньше нужного места, чтобы был виден повод. */
  function watchAt(ms: number) {
    setSeekRequest({ ms: Math.max(0, ms - LEAD_IN_MS), nonce: Date.now() });
    setView("record");
  }

  const notFinished = results.status !== "finished";
  const hasFiles = results.files.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Tabs value={view} onValueChange={(value) => setView(value === "analysis" ? "analysis" : "record")}>
        <LineTabsList aria-label={t("view.label")} className="bg-card px-4">
          <LineTabsTrigger value="record">{t("view.record")}</LineTabsTrigger>
          <LineTabsTrigger value="analysis">{t("view.analysis")}</LineTabsTrigger>
        </LineTabsList>
      </Tabs>
      {view === "analysis" && (
        <div className="min-h-0 flex-1 overflow-y-auto p-4" data-testid="analysis-view">
          <AnalysisView interviewId={interview.id} onWatch={watchAt} />
        </div>
      )}
      {upload.busy && (
        <Alert className="rounded-none border-x-0" role="status" data-testid="device-upload">
          <AlertDescription>
            {t("deviceUpload", {
              done: formatBytes(upload.progress.uploadedBytes),
              total: formatBytes(upload.progress.uploadedBytes + upload.progress.pendingBytes),
            })}
          </AlertDescription>
        </Alert>
      )}
      {notFinished && view === "record" && (
        <Alert className="rounded-none border-x-0">
          <AlertDescription>{t("notFinished")}</AlertDescription>
        </Alert>
      )}
      {view === "record" && (!hasFiles || results.track_file_count === 0) ? (
        <div className="p-4">
          <EmptyState text={originIso ? t("empty") : t("notStarted")} />
        </div>
      ) : null}
      {hasFiles && (
        <div
          data-testid="sync-player"
          className={view === "record" ? "flex min-h-0 flex-1 flex-col" : "hidden"}
        >
          <SyncPlayer
            interviewId={interview.id}
            tracks={tracks}
            totalMs={totalMs}
            startedAt={originIso}
            pauses={timelinePauses}
            marks={timelineMarks}
            mediaStates={results.media_states ?? []}
            voiceSignals={voiceQuery.data ?? []}
            files={results.files}
            mainKey={mainKey}
            onMainChange={setMainChoice}
            audioKeys={audioKeys}
            onAudioToggle={toggleAudio}
            seekTo={seekRequest}
            suspended={view !== "record"}
            side={({ timeMs, seek }) => (
              <Tabs defaultValue="agenda" className="h-full min-h-0 gap-0">
                <TabsList className="mx-3 mt-2 mb-1 w-auto self-stretch">
                  <TabsTrigger value="agenda">{t("side.agenda")}</TabsTrigger>
                  <TabsTrigger value="files">{t("side.files", { count: results.files.length })}</TabsTrigger>
                </TabsList>
                <TabsContent value="agenda" className="min-h-0 flex-1 overflow-y-auto">
                  <AgendaList marks={timelineMarks} pauses={timelinePauses} timeMs={timeMs} onSeek={seek} />
                </TabsContent>
                <TabsContent value="files" className="min-h-0 flex-1 overflow-y-auto">
                  <FilesList
                    interviewId={interview.id}
                    files={results.files}
                    startedAt={results.started_at}
                    onWatch={watch}
                  />
                </TabsContent>
              </Tabs>
            )}
          />
        </div>
      )}
    </div>
  );
}

export function ResultsPage({ id }: { id: string }) {
  const interview = useInterview(id);
  const results = useResults(id);

  if (interview.isPending || results.isPending) {
    return (
      <div className="p-4">
        <ListSkeleton rows={6} />
      </div>
    );
  }
  if (interview.isError) {
    return (
      <div className="p-4">
        <ErrorAlert error={interview.error} onRetry={() => interview.refetch()} />
      </div>
    );
  }
  if (results.isError) {
    return (
      <div className="p-4">
        <ErrorAlert error={results.error} onRetry={() => results.refetch()} />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col lg:h-screen">
      <Header interview={interview.data} results={results.data} />
      <ResultsBody key={id} interview={interview.data} results={results.data} />
    </div>
  );
}
