"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { ClientOut } from "@/api/generated/types.gen";
import { ActionsMenu } from "@/components/actions-menu";
import { useArchiveAction } from "@/components/archive-action";
import { CheckboxField } from "@/components/checkbox-field";
import { ClickableRow } from "@/components/clickable-row";
import { ColumnHeader } from "@/components/column-header";
import { EmptyState } from "@/components/empty-state";
import { NameDescriptionDialog } from "@/components/name-description-dialog";
import { PageHeader } from "@/components/page-header";
import { ErrorAlert, ListSkeleton, LoadMore } from "@/components/query-states";
import { SearchField } from "@/components/search-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { useIsAdmin } from "@/features/auth/use-is-admin";
import { clientsApi, clientsKey, useClientsList } from "@/features/clients/queries";
import { matchesName } from "@/features/clients/search";
import { useFormatDate } from "@/lib/use-format-date";

/** Меню действий строки: «Изменить» для всех, «В архив» / «Вернуть» — администратору. */
function ClientRowMenu({ client, onEdit }: { client: ClientOut; onEdit: (client: ClientOut) => void }) {
  const t = useTranslations("clients");
  const isAdmin = useIsAdmin();
  const archived = client.archived_at !== null;
  const archive = useArchiveAction({
    archived,
    archive: () => clientsApi.archive(client.id),
    unarchive: () => clientsApi.unarchive(client.id),
    invalidate: [clientsKey],
    namespace: "clients.archive",
  });

  // Без права на архив и для архивного клиента меню было бы пустым
  if (archived && !isAdmin) return null;
  return (
    <>
      <ActionsMenu label={t("rowMenu", { name: client.name })}>
        {!archived && <DropdownMenuItem onSelect={() => onEdit(client)}>{t("edit")}</DropdownMenuItem>}
        {isAdmin && (
          <DropdownMenuItem disabled={archive.pending} onSelect={archive.start}>
            {archive.label}
          </DropdownMenuItem>
        )}
      </ActionsMenu>
      {archive.dialog}
    </>
  );
}

export function ClientsList() {
  const t = useTranslations("clients");
  const isAdmin = useIsAdmin();
  const queryClient = useQueryClient();
  const formatDate = useFormatDate();
  const [includeArchived, setIncludeArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ClientOut | null>(null);
  const router = useRouter();

  const list = useClientsList(includeArchived);
  const all = list.data?.pages.flatMap((page) => page.items) ?? [];
  const searching = search.trim() !== "";
  const items = all.filter((client) => matchesName(client.name, search));

  // Поиск идёт по названию на клиенте, поэтому при вводе дозагружаем остальные страницы
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    if (searching && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [searching, hasNextPage, isFetchingNextPage, fetchNextPage]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: clientsKey });

  // Интервьюеру с одним клиентом список ни к чему: сразу открываем его проекты
  const onlyClient = !isAdmin && all.length === 1 && !hasNextPage ? all[0] : undefined;
  useEffect(() => {
    if (onlyClient) router.replace(`/clients/${onlyClient.id}`);
  }, [onlyClient, router]);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t("title")}
        className="mb-2"
        actions={
          isAdmin ? (
            <Button onClick={() => setCreating(true)}>
              <Plus aria-hidden="true" />
              {t("create")}
            </Button>
          ) : undefined
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <SearchField
          label={t("search.label")}
          placeholder={t("search.placeholder")}
          value={search}
          onChange={setSearch}
          className="w-72 max-w-full"
        />
        {isAdmin && (
          <CheckboxField label={t("showArchived")} checked={includeArchived} onChange={setIncludeArchived} />
        )}
      </div>

      {list.isPending ? (
        <ListSkeleton rows={5} rowClassName="h-14" />
      ) : list.isError ? (
        <ErrorAlert error={list.error} onRetry={() => list.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          text={
            searching && all.length > 0 ? t("emptySearch") : isAdmin ? t("empty") : t("emptyForInterviewer")
          }
        >
          {searching && all.length > 0 ? (
            <Button variant="outline" size="sm" onClick={() => setSearch("")}>
              {t("search.reset")}
            </Button>
          ) : isAdmin ? (
            <Button variant="outline" size="sm" onClick={() => setCreating(true)}>
              {t("create")}
            </Button>
          ) : null}
        </EmptyState>
      ) : (
        <>
          <div className="overflow-hidden rounded-lg border bg-card">
            <Table aria-label={t("table.label")}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <ColumnHeader className="pl-5">{t("table.name")}</ColumnHeader>
                  <ColumnHeader>{t("table.stats")}</ColumnHeader>
                  <ColumnHeader>{t("table.createdAt")}</ColumnHeader>
                  <ColumnHeader className="pr-4">
                    <span className="sr-only">{t("table.actions")}</span>
                  </ColumnHeader>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((client) => (
                  <ClickableRow key={client.id} href={`/clients/${client.id}`} className="h-14">
                    <TableCell className="max-w-0 min-w-56 pl-5">
                      <div className="flex items-center gap-2">
                        <Link
                          href={`/clients/${client.id}`}
                          className="truncate rounded-sm font-semibold hover:underline"
                        >
                          {client.name}
                        </Link>
                        {client.archived_at && (
                          <Badge variant="secondary" className="shrink-0">
                            {t("archived")}
                          </Badge>
                        )}
                      </div>
                      {client.description && (
                        <div className="truncate text-xs text-muted-foreground">{client.description}</div>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {t("stats", {
                        projects: client.projects_count ?? 0,
                        interviews: client.interviews_count ?? 0,
                      })}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{formatDate(client.created_at)}</TableCell>
                    <TableCell className="w-12 pr-4 text-right">
                      <ClientRowMenu client={client} onEdit={setEditing} />
                    </TableCell>
                  </ClickableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <LoadMore
            hasNextPage={list.hasNextPage}
            isFetching={list.isFetchingNextPage}
            onClick={() => list.fetchNextPage()}
          />
        </>
      )}

      <NameDescriptionDialog
        open={creating}
        onOpenChange={setCreating}
        title={t("createTitle")}
        submitLabel={t("createSubmit")}
        onSubmit={async (values) => {
          await clientsApi.create(values);
          await refresh();
          toast.success(t("created"));
        }}
      />
      <NameDescriptionDialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title={t("editTitle")}
        submitLabel={t("editSubmit")}
        initial={editing ?? undefined}
        onSubmit={async (values) => {
          if (!editing) return;
          await clientsApi.update(editing.id, values);
          await refresh();
          toast.success(t("updated"));
        }}
      />
    </div>
  );
}
