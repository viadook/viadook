"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { InterviewStatus } from "@/api/generated/types.gen";
import { CheckboxField } from "@/components/checkbox-field";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { FilterSelect } from "@/components/filter-select";
import { ErrorAlert, ListSkeleton, LoadMore } from "@/components/query-states";
import { Button } from "@/components/ui/button";
import { useMe } from "@/features/auth/queries";
import { useIsAdmin } from "@/features/auth/use-is-admin";
import { useClientOptions } from "@/features/clients/queries";
import { InterviewsTable } from "@/features/interviews/interviews-table";
import { useInterviewsList } from "@/features/interviews/queries";
import { useProjectOptions } from "@/features/projects/queries";

const STATUSES: InterviewStatus[] = ["planned", "waiting", "running", "paused", "finished"];

export function InterviewsList() {
  const t = useTranslations("interviews");
  const tStatus = useTranslations("interviews.status");
  const me = useMe();
  const isAdmin = useIsAdmin();

  const [status, setStatus] = useState<InterviewStatus | null>(null);
  const [clientId, setClientId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);

  const clients = useClientOptions(includeArchived);
  const projects = useProjectOptions(clientId);
  const list = useInterviewsList({ status, clientId, projectId, includeArchived });
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const filtered = status !== null || clientId !== null || projectId !== null;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <PageHeader title={t("title")} />
        <Button asChild>
          <Link href="/interviews/new">
            <Plus aria-hidden="true" />
            {t("createButton")}
          </Link>
        </Button>
      </div>

      <section aria-label={t("filters.title")} className="flex flex-wrap items-end gap-4">
        <FilterSelect
          label={t("filters.status")}
          allLabel={t("filters.all")}
          value={status}
          onChange={(value) => setStatus(value as InterviewStatus | null)}
          options={STATUSES.map((value) => ({ value, label: tStatus(value) }))}
        />
        <FilterSelect
          label={t("filters.client")}
          allLabel={t("filters.allClients")}
          value={clientId}
          onChange={(value) => {
            setClientId(value);
            setProjectId(null);
          }}
          options={(clients.data ?? []).map((client) => ({ value: client.id, label: client.name }))}
        />
        <FilterSelect
          label={t("filters.project")}
          allLabel={t("filters.allProjects")}
          value={projectId}
          onChange={setProjectId}
          options={(projects.data ?? []).map((project) => ({ value: project.id, label: project.name }))}
        />
        {isAdmin && (
          <CheckboxField
            label={t("filters.showArchived")}
            checked={includeArchived}
            onChange={setIncludeArchived}
          />
        )}
      </section>

      {list.isPending ? (
        <ListSkeleton />
      ) : list.isError ? (
        <ErrorAlert error={list.error} onRetry={() => list.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState text={filtered ? t("emptyFiltered") : t("empty")}>
          {!filtered && (
            <Button asChild variant="outline" size="sm" className="mt-3">
              <Link href="/interviews/new">{t("createButton")}</Link>
            </Button>
          )}
        </EmptyState>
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
    </div>
  );
}
