"use client";

import { useTranslations } from "next-intl";
import type { AnalysisOut } from "@/api/generated/types.gen";
import { ErrorAlert, ListSkeleton } from "@/components/query-states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useAnalysis, useAnalysisReport } from "./queries";
import { ReportView } from "./report-view";
import { StartCard } from "./start-card";

function Progress({ run }: { run: NonNullable<AnalysisOut["run"]> }) {
  const t = useTranslations("analysis");
  const percent = Math.round(run.progress * 100);
  const phase = run.phase && t.has(`phase.${run.phase}`) ? t(`phase.${run.phase}`) : null;
  return (
    <div className="flex max-w-xl flex-col gap-2" role="status">
      <p className="text-sm font-medium">
        {t(run.status === "queued" ? "progress.queued" : "progress.running")}
      </p>
      <div
        className="h-2 w-full rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-label={t("title")}
      >
        <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
      </div>
      <p className="text-xs text-muted-foreground">
        {phase ? `${phase} · ` : ""}
        {t("progress.percent", { percent })}
      </p>
    </div>
  );
}

function FailedNote({ run }: { run: NonNullable<AnalysisOut["run"]> }) {
  const t = useTranslations("analysis");
  const code = run.error_code;
  return (
    <Alert variant="destructive" data-testid="analysis-failed">
      <AlertDescription className="flex flex-col gap-1">
        <strong>{t("failed.title")}</strong>
        {code && t.has(`error.${code}`) ? t(`error.${code}`) : t("failed.unknown")}
      </AlertDescription>
    </Alert>
  );
}

/** Вкладка «Анализ»: запуск, ход работы или готовый отчёт — в зависимости от состояния на сервере. */
export function AnalysisView({
  interviewId,
  onWatch,
}: {
  interviewId: string;
  onWatch: (ms: number) => void;
}) {
  const t = useTranslations("analysis");
  const status = useAnalysis(interviewId);
  const report = useAnalysisReport(interviewId, status.data?.report_run_id ?? null);

  if (status.isPending) return <ListSkeleton rows={4} />;
  if (status.isError) return <ErrorAlert error={status.error} onRetry={() => status.refetch()} />;
  const analysis = status.data;
  const run = analysis.run;
  const active = run?.status === "queued" || run?.status === "running";

  if (analysis.report_run_id !== null) {
    return (
      <div className="flex flex-col gap-4">
        {active && run ? <Progress run={run} /> : null}
        {run?.status === "failed" ? <FailedNote run={run} /> : null}
        {report.isPending ? (
          <ListSkeleton rows={5} />
        ) : report.isError ? (
          <ErrorAlert error={report.error} onRetry={() => report.refetch()} />
        ) : (
          <ReportView interviewId={interviewId} analysis={analysis} report={report.data} onWatch={onWatch} />
        )}
      </div>
    );
  }

  return (
    <Card className="max-w-3xl">
      <CardHeader>
        <CardTitle>{t("start.title")}</CardTitle>
        <CardDescription>{t("subtitle")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {active && run ? <Progress run={run} /> : null}
        {run?.status === "failed" ? <FailedNote run={run} /> : null}
        {active ? null : <StartCard interviewId={interviewId} analysis={analysis} rerun={false} />}
      </CardContent>
    </Card>
  );
}
