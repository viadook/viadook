"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import type { ProjectOut } from "@/api/generated/types.gen";
import { useArchiveAction } from "@/components/archive-action";
import { EmptyState } from "@/components/empty-state";
import { LineTabsList, LineTabsTrigger } from "@/components/line-tabs";
import { NameDescriptionForm } from "@/components/name-description-form";
import { PageHeader } from "@/components/page-header";
import { ErrorAlert, ListSkeleton, LoadMore } from "@/components/query-states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { useMe } from "@/features/auth/queries";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { useIsAdmin } from "@/features/auth/use-is-admin";
import { InterviewsTable } from "@/features/interviews/interviews-table";
import { interviewsKey, useInterviewsList } from "@/features/interviews/queries";
import { projectsApi, projectsKey, useProject } from "@/features/projects/queries";
import { ScriptEditor } from "@/features/script/script-editor";
import {
  normalizeScript,
  scriptFromStages,
  scriptsEqual,
  validateScript,
} from "@/features/script/script-ops";
import { useUnsavedWarning } from "@/lib/use-unsaved-warning";

function TemplateSection({ project }: { project: ProjectOut }) {
  const t = useTranslations("projects.template");
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const saved = scriptFromStages(project.script_template);
  const [script, setScript] = useState(saved);
  const archived = project.archived_at !== null;

  const valid = validateScript(script).length === 0;
  const dirty = !scriptsEqual(script, saved);
  useUnsavedWarning(dirty);
  const tc = useTranslations("common");

  const save = useMutation({
    mutationFn: () => projectsApi.update(project.id, { script_template: normalizeScript(script) }),
    onSuccess: async (updated) => {
      queryClient.setQueryData([...projectsKey, "detail", project.id], updated);
      setScript(scriptFromStages(updated.script_template));
      toast.success(t("saved"));
      await queryClient.invalidateQueries({ queryKey: projectsKey });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t("title")}
        </CardTitle>
        <CardDescription>{archived ? t("archivedHint") : t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {save.isError && (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(save.error)}</AlertDescription>
          </Alert>
        )}
        <ScriptEditor value={archived ? saved : script} onChange={setScript} readOnly={archived} />
        {!archived && (
          <div>
            <Button onClick={() => save.mutate()} disabled={!dirty || !valid || save.isPending}>
              {save.isPending ? t("saving") : t("save")}
            </Button>
            {dirty && <span className="ml-3 text-sm text-muted-foreground">{tc("unsaved")}</span>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ProjectInterviews({ project }: { project: ProjectOut }) {
  const t = useTranslations("projects.interviews");
  const me = useMe();
  const isAdmin = useIsAdmin();
  const list = useInterviewsList({ projectId: project.id, includeArchived: isAdmin });
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const archived = project.archived_at !== null;

  if (list.isPending) return <ListSkeleton rows={3} rowClassName="h-14" />;
  if (list.isError) return <ErrorAlert error={list.error} onRetry={() => list.refetch()} />;
  if (items.length === 0) {
    return (
      <EmptyState text={t("empty")}>
        {!archived && (
          <Button asChild variant="outline" size="sm">
            <Link href={`/interviews/new?project_id=${project.id}`}>{t("create")}</Link>
          </Button>
        )}
      </EmptyState>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <InterviewsTable items={items} meId={me.data?.user.id} variant="project" />
      <LoadMore
        hasNextPage={list.hasNextPage}
        isFetching={list.isFetchingNextPage}
        onClick={() => list.fetchNextPage()}
      />
    </div>
  );
}

/** Вкладка «Настройки»: название, описание и (администратору) архив. */
function ProjectSettings({ project }: { project: ProjectOut }) {
  const t = useTranslations("projects.settings");
  const queryClient = useQueryClient();
  const isAdmin = useIsAdmin();
  const archived = project.archived_at !== null;
  const archive = useArchiveAction({
    archived,
    archive: () => projectsApi.archive(project.id),
    unarchive: () => projectsApi.unarchive(project.id),
    invalidate: [projectsKey, interviewsKey],
    namespace: "projects.archive",
  });

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle role="heading" aria-level={2}>
            {t("title")}
          </CardTitle>
          {archived && <CardDescription>{t("archivedHint")}</CardDescription>}
        </CardHeader>
        <CardContent className="max-w-xl">
          {/* key: после сохранения форма пересоздаётся с актуальными значениями и снова «без изменений» */}
          <NameDescriptionForm
            key={project.updated_at}
            initial={project}
            disabled={archived}
            submitLabel={t("save")}
            onSubmit={async (values) => {
              await projectsApi.update(project.id, values);
              await queryClient.invalidateQueries({ queryKey: projectsKey });
              toast.success(t("saved"));
            }}
          />
        </CardContent>
      </Card>
      {isAdmin && (
        <Card>
          <CardHeader>
            <CardTitle role="heading" aria-level={2}>
              {t("archiveTitle")}
            </CardTitle>
            <CardDescription>{t("archiveDescription")}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" onClick={archive.start} disabled={archive.pending}>
              {archive.label}
            </Button>
            {archive.dialog}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export function ProjectCard({ id }: { id: string }) {
  const t = useTranslations("projects");
  const tc = useTranslations("clients");
  const project = useProject(id);

  if (project.isPending) return <ListSkeleton rows={4} />;
  if (project.isError) return <ErrorAlert error={project.error} onRetry={() => project.refetch()} />;

  const data = project.data;
  const archived = data.archived_at !== null;

  return (
    <div>
      <PageHeader
        title={data.name}
        breadcrumbs={[
          { label: tc("title"), href: "/clients" },
          { label: data.client_name, href: `/clients/${data.client_id}` },
        ]}
        badge={archived ? <Badge variant="secondary">{t("archived")}</Badge> : undefined}
        description={data.description ?? undefined}
        actions={
          !archived && (
            <Button asChild>
              <Link href={`/interviews/new?project_id=${data.id}`}>
                <Plus aria-hidden="true" />
                {t("interviews.create")}
              </Link>
            </Button>
          )
        }
      />

      <Tabs defaultValue="interviews" className="gap-4">
        <LineTabsList aria-label={t("tabs.label")}>
          <LineTabsTrigger value="interviews">{t("tabs.interviews")}</LineTabsTrigger>
          <LineTabsTrigger value="script">{t("tabs.script")}</LineTabsTrigger>
          <LineTabsTrigger value="settings">{t("tabs.settings")}</LineTabsTrigger>
        </LineTabsList>
        <TabsContent value="interviews">
          <ProjectInterviews project={data} />
        </TabsContent>
        <TabsContent value="script" forceMount className="data-[state=inactive]:hidden">
          <TemplateSection key={data.id} project={data} />
        </TabsContent>
        <TabsContent value="settings">
          <ProjectSettings project={data} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
