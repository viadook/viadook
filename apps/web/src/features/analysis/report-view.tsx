"use client";

import { ChevronRight, Download, EyeOff, Info } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import type { AnalysisOut, InsightReport } from "@/api/generated/types.gen";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Timecode } from "@/components/timecode";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { useIsAdmin } from "@/features/auth/use-is-admin";
import { formatClock } from "@/features/results/timeline";
import { useFormatDateTime } from "@/lib/use-format-date";
import { Behaviorogram } from "./behaviorogram";
import { DifficultyChart } from "./difficulty-chart";
import { HumanSummary } from "./human-summary";
import { LevelPill } from "./level-pill";
import {
  hardestStage,
  hasIndex,
  momentsByScore,
  percent,
  seconds,
  stagesCsv,
  stageTitle,
  stageTitles,
} from "./model";
import { MomentsCard } from "./moments-card";
import { useAnalysisTranscript, useArchiveAnalysis } from "./queries";
import { StagesCard } from "./stages-card";
import { StartCard } from "./start-card";
import { TalkCard } from "./talk-card";
import { TranscriptCard } from "./transcript-card";

function downloadCsv(report: InsightReport) {
  const url = URL.createObjectURL(new Blob([stagesCsv(report)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "analysis-stages.csv";
  link.click();
  URL.revokeObjectURL(url);
}

function Fact({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="flex min-w-40 flex-1 flex-col gap-1 rounded-lg border bg-card p-4">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-base font-semibold">{children}</dd>
      {hint ? <dd className="text-xs text-muted-foreground">{hint}</dd> : null}
    </div>
  );
}

function ModulesLine({ report }: { report: InsightReport }) {
  const t = useTranslations("analysis.modules");
  return (
    <p className="text-xs text-muted-foreground">
      {t("title")}:{" "}
      {report.modules
        .map((module) => {
          const state = t(module.state);
          const reason =
            module.reason && t.has(`reason.${module.reason}`) ? ` — ${t(`reason.${module.reason}`)}` : "";
          return `${t(module.key)}: ${state}${module.state === "used" ? "" : reason}`;
        })
        .join(" · ")}
    </p>
  );
}

/** «Скрыть анализ» для администратора: запуск уходит в архив, записи не меняются. Права проверяет API. */
function HideAnalysis({ interviewId, runId }: { interviewId: string; runId: string }) {
  const t = useTranslations("analysis.hide");
  const errorMessage = useApiErrorMessage();
  const archive = useArchiveAnalysis(interviewId);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          archive.reset();
          setOpen(true);
        }}
      >
        <EyeOff aria-hidden="true" />
        {t("button")}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t("title")}
        description={t("warning")}
        confirmLabel={t("confirm")}
        pending={archive.isPending}
        error={archive.isError ? errorMessage(archive.error) : null}
        onConfirm={() =>
          archive.mutate(runId, {
            onSuccess: () => {
              setOpen(false);
              toast.success(t("done"));
            },
          })
        }
        destructive
      />
    </>
  );
}

const GUIDE_KEYS = ["index", "levels", "compare", "trust", "notEmotions", "next"] as const;

/** Короткая памятка «Как читать оценку»: свёрнута, чтобы не мешать тем, кто уже знает. */
function HowToRead() {
  const t = useTranslations("analysis");
  return (
    <details className="group rounded-lg border bg-card" data-testid="how-to-read">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-3 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        <Info aria-hidden="true" className="size-4 text-muted-foreground" />
        {t("report.howTitle")}
      </summary>
      <ul className="flex max-w-prose list-disc flex-col gap-1.5 pr-4 pb-4 pl-12 text-sm text-muted-foreground">
        {GUIDE_KEYS.map((key) => (
          <li key={key}>{t(`guide.${key}`)}</li>
        ))}
      </ul>
    </details>
  );
}

/** Готовый отчёт: итог, памятка, график, этапы, моменты, ход разговора, расшифровка. */
export function ReportView({
  interviewId,
  analysis,
  report,
  onWatch,
}: {
  interviewId: string;
  analysis: AnalysisOut;
  report: InsightReport;
  onWatch: (ms: number) => void;
}) {
  const t = useTranslations("analysis");
  const formatDateTime = useFormatDateTime();
  const titles = useMemo(() => stageTitles(report.stages), [report.stages]);
  const hardest = hardestStage(report.stages);
  const shownMoments = useMemo(() => momentsByScore(report, "all"), [report]);
  const transcriptAvailable = report.modules.some((m) => m.key === "transcript" && m.state === "used");
  const transcriptQuery = useAnalysisTranscript(interviewId, analysis.report_run_id, transcriptAvailable);
  const showStart = analysis.run?.status !== "queued" && analysis.run?.status !== "running";
  const isAdmin = useIsAdmin();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="text-sm text-muted-foreground">
          {t("report.generated", { date: formatDateTime(report.generated_at) })}
        </p>
        <Button variant="outline" size="sm" onClick={() => downloadCsv(report)}>
          <Download aria-hidden="true" />
          {t("report.csv")}
        </Button>
        {isAdmin && analysis.report_run_id ? (
          <HideAnalysis interviewId={interviewId} runId={analysis.report_run_id} />
        ) : null}
      </div>

      <HowToRead />

      <dl className="flex flex-wrap gap-3" data-testid="summary">
        <Fact
          label={t("summary.hardest")}
          hint={
            hardest && hasIndex(hardest)
              ? t("summary.hardestHint", { index: Math.round(hardest.index) })
              : undefined
          }
        >
          {hardest && hasIndex(hardest) ? (
            <span className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="text-left hover:underline"
                onClick={() => onWatch(hardest.offset_ms)}
              >
                {stageTitle(hardest)}
              </button>
              <LevelPill level={hardest.level} />
            </span>
          ) : (
            <span className="text-sm font-normal text-muted-foreground">{t("summary.noHardest")}</span>
          )}
        </Fact>
        <Fact label={t("summary.moments")}>
          <span className="tabular-nums">{report.top_moment_ids.length}</span>
        </Fact>
        <Fact label={t("summary.respondentShare")}>
          <span className="tabular-nums">{percent(report.overall.respondent_share)}</span>
        </Fact>
        <Fact label={t("summary.answerLatency")}>
          <span className="tabular-nums">
            {report.overall.answer_latency_median_ms === null
              ? "—"
              : `${seconds(report.overall.answer_latency_median_ms)} с`}
          </span>
        </Fact>
      </dl>

      <Card>
        <CardHeader>
          <CardTitle>{t("chart.title")}</CardTitle>
          <CardDescription>{t("chart.hint")}</CardDescription>
        </CardHeader>
        <CardContent>
          <DifficultyChart report={report} moments={shownMoments.slice(0, 40)} onWatch={onWatch} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("tracks.title")}</CardTitle>
          <CardDescription>{t("tracks.subtitle")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <HumanSummary report={report} />
          <Behaviorogram
            report={report}
            transcript={transcriptQuery.data?.segments ?? []}
            onWatch={onWatch}
          />
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("stages.title")}</CardTitle>
            <CardDescription>
              <Timecode>{formatClock(report.duration_ms)}</Timecode>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <StagesCard stages={report.stages} onWatch={onWatch} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("moments.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <MomentsCard report={report} stageTitles={titles} onWatch={onWatch} />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("talk.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <TalkCard stats={report.overall} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("transcript.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <TranscriptCard
              interviewId={interviewId}
              runId={analysis.report_run_id}
              available={transcriptAvailable}
              onWatch={onWatch}
            />
          </CardContent>
        </Card>
      </div>

      <ModulesLine report={report} />

      {showStart ? (
        <Card>
          <CardContent>
            <StartCard interviewId={interviewId} analysis={analysis} rerun />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
