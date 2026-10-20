"use client";

import { useTranslations } from "next-intl";
import { ActionsMenu } from "@/components/actions-menu";
import { useArchiveAction } from "@/components/archive-action";
import { PageHeader } from "@/components/page-header";
import { ErrorAlert, ListSkeleton } from "@/components/query-states";
import { Badge } from "@/components/ui/badge";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useMe } from "@/features/auth/queries";
import { useIsAdmin } from "@/features/auth/use-is-admin";
import { InterviewAction } from "@/features/interviews/interview-action";
import { InterviewDetailsCard } from "@/features/interviews/interview-details-card";
import {
  InterviewScriptEditor,
  InterviewScriptReadOnly,
} from "@/features/interviews/interview-script-section";
import { InterviewStateCard } from "@/features/interviews/interview-state-card";
import { PreparationCard } from "@/features/interviews/preparation-card";
import { interviewsApi, interviewsKey, useInterview } from "@/features/interviews/queries";
import { RespondentLinkSection } from "@/features/interviews/respondent-link-section";
import { StatusBadge } from "@/features/interviews/status-badge";
import { useRespondentLink } from "@/features/interviews/use-respondent-link";

export function InterviewCard({ id }: { id: string }) {
  const interview = useInterview(id);
  if (interview.isPending) return <ListSkeleton rows={5} />;
  if (interview.isError) return <ErrorAlert error={interview.error} onRetry={() => interview.refetch()} />;
  return <InterviewPage data={interview.data} />;
}

type Data = NonNullable<ReturnType<typeof useInterview>["data"]>;

function InterviewPage({ data }: { data: Data }) {
  const t = useTranslations("interviews.card");
  const tc = useTranslations("clients");
  const me = useMe();
  const isAdmin = useIsAdmin();
  const link = useRespondentLink(data);
  const archived = data.archived_at !== null;
  const archive = useArchiveAction({
    archived,
    archive: () => interviewsApi.archive(data.id),
    unarchive: () => interviewsApi.unarchive(data.id),
    invalidate: [interviewsKey],
    namespace: "interviews.archive",
  });
  // Редактировать и готовить можно, пока комната не открыта
  const preparing = data.status === "planned" && !archived;

  return (
    <div>
      <PageHeader
        title={data.title}
        breadcrumbs={[
          { label: tc("title"), href: "/clients" },
          { label: data.client.name, href: `/clients/${data.client.id}` },
          { label: data.project.name, href: `/projects/${data.project.id}` },
        ]}
        badge={
          <>
            <StatusBadge status={data.status} />
            {archived && <Badge variant="secondary">{t("archived")}</Badge>}
          </>
        }
        actions={
          <>
            {!archived && <InterviewAction interview={data} meId={me.data?.user.id} size="default" onCard />}
            {isAdmin && (
              <ActionsMenu label={t("menu")} size="icon">
                <DropdownMenuItem disabled={archive.pending} onSelect={archive.start}>
                  {archive.label}
                </DropdownMenuItem>
              </ActionsMenu>
            )}
          </>
        }
      />
      {archive.dialog}

      <div className="grid items-start gap-4 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
          {preparing ? (
            <>
              <PreparationCard interview={data} link={link} />
              <RespondentLinkSection link={link} />
              <InterviewScriptEditor key={data.id} interview={data} />
            </>
          ) : (
            <>
              <InterviewStateCard interview={data} />
              {data.status !== "finished" && !archived && <RespondentLinkSection link={link} />}
              <InterviewScriptReadOnly interview={data} />
            </>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <InterviewDetailsCard interview={data} />
        </div>
      </div>
    </div>
  );
}
