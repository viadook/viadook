"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { ClientOut } from "@/api/generated/types.gen";
import { ArchiveButton } from "@/components/archive-button";
import { CheckboxField } from "@/components/checkbox-field";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { NameDescriptionDialog } from "@/components/name-description-dialog";
import { ErrorAlert, ListSkeleton, LoadMore } from "@/components/query-states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useIsAdmin } from "@/features/auth/use-is-admin";
import { clientsApi, clientsKey, useClientsList } from "@/features/clients/queries";
import { useFormatDate } from "@/lib/use-format-date";

export function ClientsList() {
  const t = useTranslations("clients");
  const isAdmin = useIsAdmin();
  const queryClient = useQueryClient();
  const formatDate = useFormatDate();
  const [includeArchived, setIncludeArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ClientOut | null>(null);

  const list = useClientsList(includeArchived);
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];

  const refresh = () => queryClient.invalidateQueries({ queryKey: clientsKey });

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <PageHeader title={t("title")} />
        <Button onClick={() => setCreating(true)}>
          <Plus aria-hidden="true" />
          {t("create")}
        </Button>
      </div>

      {isAdmin && (
        <CheckboxField label={t("showArchived")} checked={includeArchived} onChange={setIncludeArchived} />
      )}

      {list.isPending ? (
        <ListSkeleton />
      ) : list.isError ? (
        <ErrorAlert error={list.error} onRetry={() => list.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState text={t("empty")}>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => setCreating(true)}>
            {t("create")}
          </Button>
        </EmptyState>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("table.name")}</TableHead>
                <TableHead>{t("table.description")}</TableHead>
                <TableHead>{t("table.createdAt")}</TableHead>
                <TableHead>
                  <span className="sr-only">{t("table.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((client) => (
                <TableRow key={client.id}>
                  <TableCell className="font-medium">
                    <Link href={`/clients/${client.id}`} className="hover:underline">
                      {client.name}
                    </Link>
                    {client.archived_at && (
                      <Badge variant="secondary" className="ml-2">
                        {t("archived")}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="max-w-96 truncate text-muted-foreground">
                    {client.description ?? "—"}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{formatDate(client.created_at)}</TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-2">
                      {!client.archived_at && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setEditing(client)}
                          aria-label={t("editNamed", { name: client.name })}
                        >
                          {t("edit")}
                        </Button>
                      )}
                      {isAdmin && (
                        <ArchiveButton
                          size="sm"
                          archived={client.archived_at !== null}
                          archive={() => clientsApi.archive(client.id)}
                          unarchive={() => clientsApi.unarchive(client.id)}
                          invalidate={[clientsKey]}
                          namespace="clients.archive"
                        />
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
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
        }}
      />
    </div>
  );
}
