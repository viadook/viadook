"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { ActionsMenu } from "@/components/actions-menu";
import { useArchiveAction } from "@/components/archive-action";
import { CheckboxField } from "@/components/checkbox-field";
import { ClickableRow } from "@/components/clickable-row";
import { ColumnHeader } from "@/components/column-header";
import { EmptyState } from "@/components/empty-state";
import { NameDescriptionDialog } from "@/components/name-description-dialog";
import { PageHeader } from "@/components/page-header";
import { ErrorAlert, ListSkeleton, LoadMore } from "@/components/query-states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { useIsAdmin } from "@/features/auth/use-is-admin";
import { ClientTeamCard } from "@/features/clients/client-team-card";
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
  const archived = client.data ? client.data.archived_at !== null : false;
  const archive = useArchiveAction({
    archived,
    archive: () => clientsApi.archive(id),
    unarchive: () => clientsApi.unarchive(id),
    invalidate: [clientsKey, projectsKey],
    namespace: "clients.archive",
  });

  if (client.isPending) return <ListSkeleton rows={3} />;
  if (client.isError) return <ErrorAlert error={client.error} onRetry={() => client.refetch()} />;

  const data = client.data;

  return (
    <div>
      <PageHeader
        title={data.name}
        breadcrumbs={[{ label: t("title"), href: "/clients" }]}
        badge={archived ? <Badge variant="secondary">{t("archived")}</Badge> : undefined}
        description={data.description ?? undefined}
        actions={
          <>
            {!archived && (
              <Button variant="outline" onClick={() => setEditing(true)}>
                {t("edit")}
              </Button>
            )}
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

      <Card>
        <CardHeader>
          <CardTitle role="heading" aria-level={2}>
            {tp("title")}
          </CardTitle>
          {!archived && (
            <CardAction>
              <Button onClick={() => setCreatingProject(true)}>
                <Plus aria-hidden="true" />
                {tp("create")}
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <CardContent className="flex flex-col gap-4 px-0">
          {isAdmin && (
            <div className="px-5">
              <CheckboxField
                label={tp("showArchived")}
                checked={includeArchived}
                onChange={setIncludeArchived}
              />
            </div>
          )}
          {projects.isPending ? (
            <div className="px-5">
              <ListSkeleton rows={3} rowClassName="h-14" />
            </div>
          ) : projects.isError ? (
            <div className="px-5">
              <ErrorAlert error={projects.error} onRetry={() => projects.refetch()} />
            </div>
          ) : items.length === 0 ? (
            <div className="px-5">
              <EmptyState text={tp("empty")}>
                {!archived && (
                  <Button variant="outline" size="sm" onClick={() => setCreatingProject(true)}>
                    {tp("create")}
                  </Button>
                )}
              </EmptyState>
            </div>
          ) : (
            <>
              <div className="border-y">
                <Table aria-label={tp("table.label")}>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <ColumnHeader className="pl-5">{tp("table.name")}</ColumnHeader>
                      <ColumnHeader>{tp("table.interviews")}</ColumnHeader>
                      <ColumnHeader className="pr-5">{tp("table.createdAt")}</ColumnHeader>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((project) => (
                      <ClickableRow key={project.id} href={`/projects/${project.id}`} className="h-14">
                        <TableCell className="max-w-0 min-w-56 pl-5">
                          <div className="flex items-center gap-2">
                            <Link
                              href={`/projects/${project.id}`}
                              className="truncate rounded-sm font-semibold hover:underline"
                            >
                              {project.name}
                            </Link>
                            {project.archived_at && (
                              <Badge variant="secondary" className="shrink-0">
                                {tp("archived")}
                              </Badge>
                            )}
                          </div>
                          {project.description && (
                            <div className="truncate text-xs text-muted-foreground">
                              {project.description}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {tp("interviewsCount", { count: project.interviews_count ?? 0 })}
                        </TableCell>
                        <TableCell className="pr-5 text-muted-foreground">
                          {formatDate(project.created_at)}
                        </TableCell>
                      </ClickableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <LoadMore
                hasNextPage={projects.hasNextPage}
                isFetching={projects.isFetchingNextPage}
                onClick={() => projects.fetchNextPage()}
              />
            </>
          )}
        </CardContent>
      </Card>

      {isAdmin && !archived && (
        <div className="mt-4">
          <ClientTeamCard clientId={id} clientName={data.name} />
        </div>
      )}

      <NameDescriptionDialog
        open={editing}
        onOpenChange={setEditing}
        title={t("editTitle")}
        submitLabel={t("editSubmit")}
        initial={data}
        onSubmit={async (values) => {
          await clientsApi.update(id, values);
          await queryClient.invalidateQueries({ queryKey: clientsKey });
          toast.success(t("updated"));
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
          toast.success(tp("created"));
          router.push(`/projects/${project.id}`);
        }}
      />
    </div>
  );
}
