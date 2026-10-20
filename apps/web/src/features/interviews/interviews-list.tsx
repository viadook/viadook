"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { CheckboxField } from "@/components/checkbox-field";
import { EmptyState } from "@/components/empty-state";
import { FilterSelect } from "@/components/filter-select";
import { LineTabsList, LineTabsTrigger } from "@/components/line-tabs";
import { PageHeader } from "@/components/page-header";
import { ErrorAlert, ListSkeleton, LoadMore } from "@/components/query-states";
import { SearchField } from "@/components/search-field";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { useMe } from "@/features/auth/queries";
import { useIsAdmin } from "@/features/auth/use-is-admin";
import { useClientOptions } from "@/features/clients/queries";
import { InterviewsTable } from "@/features/interviews/interviews-table";
import {
  LIST_TABS,
  type ListTab,
  pickDefaultTab,
  TAB_STATUSES,
  tabCount,
} from "@/features/interviews/list-tabs";
import { useInterviewsList, useInterviewsSummary } from "@/features/interviews/queries";
import { useProjectOptions } from "@/features/projects/queries";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { cn } from "@/lib/utils";

export function InterviewsList() {
  const t = useTranslations("interviews");
  const me = useMe();
  const isAdmin = useIsAdmin();
  const summary = useInterviewsSummary();

  const [chosenTab, setChosenTab] = useState<ListTab | null>(null);
  const [search, setSearch] = useState("");
  const [clientId, setClientId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);
  const q = useDebouncedValue(search, 300);

  // Вкладка, поиск и фильтры живут в адресе: страницу можно обновить или отправить коллеге, ничего не потеряется
  const [urlRead, setUrlRead] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlTab = params.get("tab");
    if (urlTab && (LIST_TABS as string[]).includes(urlTab)) setChosenTab(urlTab as ListTab);
    setSearch(params.get("q") ?? "");
    setClientId(params.get("client"));
    setProjectId(params.get("project"));
    setUrlRead(true);
  }, []);
  useEffect(() => {
    if (!urlRead) return;
    const params = new URLSearchParams();
    if (chosenTab) params.set("tab", chosenTab);
    if (search.trim()) params.set("q", search);
    if (clientId) params.set("client", clientId);
    if (projectId) params.set("project", projectId);
    const query = params.toString();
    window.history.replaceState(null, "", query ? `?${query}` : window.location.pathname);
  }, [urlRead, chosenTab, search, clientId, projectId]);

  // Пока счётчики не пришли, вкладку не выбираем: иначе список мигнёт не тем содержимым
  const tab: ListTab | null =
    chosenTab ?? (summary.data ? pickDefaultTab(summary.data) : summary.isError ? "all" : null);

  const clients = useClientOptions(includeArchived);
  const projects = useProjectOptions(clientId);
  const list = useInterviewsList({
    statuses: tab ? TAB_STATUSES[tab] : null,
    q,
    clientId,
    projectId,
    includeArchived,
  });
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const filtered = q.trim() !== "" || clientId !== null || projectId !== null;

  const resetFilters = () => {
    setSearch("");
    setClientId(null);
    setProjectId(null);
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t("title")}
        className="mb-2"
        actions={
          <Button asChild>
            <Link href="/interviews/new">
              <Plus aria-hidden="true" />
              {t("createButton")}
            </Link>
          </Button>
        }
      />

      <Tabs
        value={tab ?? undefined}
        onValueChange={(value) => setChosenTab(value as ListTab)}
        className="gap-4"
      >
        <LineTabsList aria-label={t("tabs.label")}>
          {LIST_TABS.map((key) => (
            <LineTabsTrigger key={key} value={key}>
              {key === "active" && (summary.data?.active ?? 0) > 0 && (
                <span aria-hidden="true" className="size-2 rounded-full bg-status-live" />
              )}
              {t(`tabs.${key}`)}
              {summary.data && (
                <span
                  className={cn(
                    "rounded-full bg-muted px-1.5 text-xs font-medium tabular-nums text-muted-foreground",
                    key === "active" && summary.data.active > 0 && "bg-status-live-soft text-foreground",
                  )}
                >
                  {tabCount(summary.data, key)}
                </span>
              )}
            </LineTabsTrigger>
          ))}
        </LineTabsList>

        <section aria-label={t("filters.title")} className="flex flex-wrap items-center gap-3">
          <SearchField
            label={t("search.label")}
            placeholder={t("search.placeholder")}
            value={search}
            onChange={setSearch}
            className="w-72 max-w-full"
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

        {tab && (
          <TabsContent value={tab} className="flex flex-col gap-4">
            {list.isPending ? (
              <ListSkeleton rows={5} rowClassName="h-14" />
            ) : list.isError ? (
              <ErrorAlert error={list.error} onRetry={() => list.refetch()} />
            ) : items.length === 0 ? (
              <EmptyState text={filtered ? t("empty.filtered") : t(`empty.${tab}`)}>
                {filtered ? (
                  <Button variant="outline" size="sm" onClick={resetFilters}>
                    {t("filters.reset")}
                  </Button>
                ) : tab === "active" ? (
                  <Button variant="outline" size="sm" onClick={() => setChosenTab("planned")}>
                    {t("empty.activeAction")}
                  </Button>
                ) : tab === "finished" ? null : (
                  <Button asChild variant="outline" size="sm">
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
          </TabsContent>
        )}
        {!tab && <ListSkeleton rows={5} rowClassName="h-14" />}
      </Tabs>
    </div>
  );
}
