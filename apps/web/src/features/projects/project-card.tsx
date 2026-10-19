"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import type { ProjectOut } from "@/api/generated/types.gen";
import { ArchiveButton } from "@/components/archive-button";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { NameDescriptionDialog } from "@/components/name-description-dialog";
import { ErrorAlert, ListSkeleton, LoadMore } from "@/components/query-states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

function TemplateSection({ project }: { project: ProjectOut }) {
  const t = useTranslations("projects.template");
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const saved = scriptFromStages(project.script_template);
  const [script, setScript] = useState(saved);
  const archived = project.archived_at !== null;

  const valid = validateScript(script).length === 0;
  const dirty = !scriptsEqual(script, saved);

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

  return (
    <section className="flex flex-col gap-4" aria-labelledby="project-interviews-heading">
      <div className="flex items-center justify-between gap-4">
        <h2 id="project-interviews-heading" className="text-lg font-semibold">
          {t("title")}
        </h2>
        {!archived && (
          <Button asChild>
            <Link href={`/interviews/new?project_id=${project.id}`}>
              <Plus aria-hidden="true" />
              {t("create")}
            </Link>
          </Button>
        )}
      </div>
      {list.isPending ? (
        <ListSkeleton rows={3} />
      ) : list.isError ? (
        <ErrorAlert error={list.error} onRetry={() => list.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState text={t("empty")} />
      ) : (
        <>
          <InterviewsTable items={items} meId={me.data?.user.id} />
          <LoadMore
            hasNextPage={list.hasNextPage}
            isFetching={list.isFetchingNextPage}
            onClick={() => list.fetchNextPage()}
          />
        </>
      )}
    </section>
  );
}

export function ProjectCard({ id }: { id: string }) {
  const t = useTranslations("projects");
  const queryClient = useQueryClient();
  const isAdmin = useIsAdmin();
  const [editing, setEditing] = useState(false);
  const project = useProject(id);

  if (project.isPending) return <ListSkeleton rows={4} />;
  if (project.isError) return <ErrorAlert error={project.error} onRetry={() => project.refetch()} />;

  const data = project.data;
  const archived = data.archived_at !== null;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link
          href={`/clients/${data.client_id}`}
          className="w-fit text-sm text-muted-foreground hover:underline"
        >
          {t("backToClient", { name: data.client_name })}
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <PageHeader title={data.name} />
          {archived && <Badge variant="secondary">{t("archived")}</Badge>}
        </div>
        <p className="text-sm text-muted-foreground">{data.description ?? t("noDescription")}</p>
        <div className="flex flex-wrap items-center gap-2">
          {!archived && (
            <Button variant="outline" onClick={() => setEditing(true)}>
              {t("edit")}
            </Button>
          )}
          {isAdmin && (
            <ArchiveButton
              archived={archived}
              archive={() => projectsApi.archive(id)}
              unarchive={() => projectsApi.unarchive(id)}
              invalidate={[projectsKey, interviewsKey]}
              namespace="projects.archive"
            />
          )}
        </div>
      </div>

      <TemplateSection key={data.id} project={data} />
      <ProjectInterviews project={data} />

      <NameDescriptionDialog
        open={editing}
        onOpenChange={setEditing}
        title={t("editTitle")}
        submitLabel={t("editSubmit")}
        initial={data}
        onSubmit={async (values) => {
          await projectsApi.update(id, values);
          await queryClient.invalidateQueries({ queryKey: projectsKey });
        }}
      />
    </div>
  );
}
