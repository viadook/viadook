"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { ArchiveButton } from "@/components/archive-button";
import { CheckboxField } from "@/components/checkbox-field";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { NameDescriptionDialog } from "@/components/name-description-dialog";
import { ErrorAlert, ListSkeleton, LoadMore } from "@/components/query-states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useIsAdmin } from "@/features/auth/use-is-admin";
import { clientsApi, clientsKey, useClient } from "@/features/clients/queries";
import { projectsApi, projectsKey, useProjectsList } from "@/features/projects/queries";
import { useFormatDate } from "@/lib/use-format-date";

export function ClientCard({ id }: { id: string }) {
  const t = useTranslations("clients");
  const tp = useTranslations("projects");
  const router = useRouter();
  const queryClient = useQueryClient();
  const isAdmin = useIsAdmin();
  const formatDate = useFormatDate();
  const [includeArchived, setIncludeArchived] = useState(false);
  const [editing, setEditing] = useState(false);
  const [creatingProject, setCreatingProject] = useState(false);

  const client = useClient(id);
  const projects = useProjectsList(id, includeArchived);
  const items = projects.data?.pages.flatMap((page) => page.items) ?? [];

  if (client.isPending) return <ListSkeleton rows={3} />;
  if (client.isError) return <ErrorAlert error={client.error} onRetry={() => client.refetch()} />;

  const data = client.data;
  const archived = data.archived_at !== null;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/clients" className="w-fit text-sm text-muted-foreground hover:underline">
          {t("backToList")}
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
              archive={() => clientsApi.archive(id)}
              unarchive={() => clientsApi.unarchive(id)}
              invalidate={[clientsKey, projectsKey]}
              namespace="clients.archive"
            />
          )}
        </div>
      </div>

      <section className="flex flex-col gap-4" aria-labelledby="client-projects-heading">
        <div className="flex items-center justify-between gap-4">
          <h2 id="client-projects-heading" className="text-lg font-semibold">
            {tp("title")}
          </h2>
          {!archived && (
            <Button onClick={() => setCreatingProject(true)}>
              <Plus aria-hidden="true" />
              {tp("create")}
            </Button>
          )}
        </div>
        {isAdmin && (
          <CheckboxField label={tp("showArchived")} checked={includeArchived} onChange={setIncludeArchived} />
        )}
        {projects.isPending ? (
          <ListSkeleton rows={3} />
        ) : projects.isError ? (
          <ErrorAlert error={projects.error} onRetry={() => projects.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState text={tp("empty")}>
            {!archived && (
              <Button variant="outline" size="sm" className="mt-3" onClick={() => setCreatingProject(true)}>
                {tp("create")}
              </Button>
            )}
          </EmptyState>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tp("table.name")}</TableHead>
                  <TableHead>{tp("table.description")}</TableHead>
                  <TableHead>{tp("table.createdAt")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((project) => (
                  <TableRow key={project.id}>
                    <TableCell className="font-medium">
                      <Link href={`/projects/${project.id}`} className="hover:underline">
                        {project.name}
                      </Link>
                      {project.archived_at && (
                        <Badge variant="secondary" className="ml-2">
                          {tp("archived")}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="max-w-96 truncate text-muted-foreground">
                      {project.description ?? "—"}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{formatDate(project.created_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <LoadMore
              hasNextPage={projects.hasNextPage}
              isFetching={projects.isFetchingNextPage}
              onClick={() => projects.fetchNextPage()}
            />
          </>
        )}
      </section>

      <NameDescriptionDialog
        open={editing}
        onOpenChange={setEditing}
        title={t("editTitle")}
        submitLabel={t("editSubmit")}
        initial={data}
        onSubmit={async (values) => {
          await clientsApi.update(id, values);
          await queryClient.invalidateQueries({ queryKey: clientsKey });
        }}
      />
      <NameDescriptionDialog
        open={creatingProject}
        onOpenChange={setCreatingProject}
        title={tp("createTitle")}
        description={tp("createHint")}
        submitLabel={tp("createSubmit")}
        onSubmit={async (values) => {
          const project = await projectsApi.create({ client_id: id, ...values });
          await queryClient.invalidateQueries({ queryKey: projectsKey });
          router.push(`/projects/${project.id}`);
        }}
      />
    </div>
  );
}
