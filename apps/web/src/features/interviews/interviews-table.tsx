"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { InterviewItem, InterviewStatus } from "@/api/generated/types.gen";
import { ClickableRow } from "@/components/clickable-row";
import { ColumnHeader } from "@/components/column-header";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { When } from "@/components/when";
import { InterviewAction } from "@/features/interviews/interview-action";
import { StatusBadge } from "@/features/interviews/status-badge";
import { cn } from "@/lib/utils";

/** Цвет полоски у идущих интервью (токены статусов). */
const STRIPE: Partial<Record<InterviewStatus, string>> = {
  running: "bg-status-live",
  paused: "bg-status-paused",
  waiting: "bg-status-waiting",
};

/** Какая дата описывает интервью: у завершённых — конец, у идущих — начало, у запланированных — создание. */
function whenOf(item: InterviewItem): string {
  if (item.status === "finished") return item.ended_at ?? item.started_at ?? item.created_at;
  if (item.status === "planned") return item.created_at;
  return item.started_at ?? item.opened_at ?? item.created_at;
}

type Props = {
  items: InterviewItem[];
  meId: string | undefined;
  /** `all` — под названием «Клиент / Проект»; `project` — таблица внутри проекта, контекст не нужен. */
  variant?: "all" | "project";
};

/** Таблица интервью: одна строка — одно интервью; строка кликабельна, кнопки внутри работают отдельно. */
export function InterviewsTable({ items, meId, variant = "all" }: Props) {
  const t = useTranslations("interviews.table");

  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Table aria-label={t("label")} className="table-fixed">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <ColumnHeader className="pl-5">{t("title")}</ColumnHeader>
            <ColumnHeader className="w-32">{t("status")}</ColumnHeader>
            <ColumnHeader className="hidden w-36 xl:table-cell">{t("lead")}</ColumnHeader>
            <ColumnHeader className="w-32">{t("when")}</ColumnHeader>
            <ColumnHeader className="w-44 pr-4 text-right">
              <span className="sr-only">{t("actions")}</span>
            </ColumnHeader>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <ClickableRow key={item.id} href={`/interviews/${item.id}`} className="h-14">
              <TableCell className="relative pl-5">
                {STRIPE[item.status] && (
                  <span
                    aria-hidden="true"
                    className={cn("absolute inset-y-0 left-0 w-1", STRIPE[item.status])}
                  />
                )}
                <div className="flex items-center gap-2">
                  <Link
                    href={`/interviews/${item.id}`}
                    title={item.title}
                    className="truncate rounded-sm font-semibold hover:underline"
                  >
                    {item.title}
                  </Link>
                  {item.archived_at && (
                    <Badge variant="secondary" className="shrink-0">
                      {t("archived")}
                    </Badge>
                  )}
                </div>
                {variant === "all" && (
                  <div className="truncate text-xs text-muted-foreground">
                    {t("context", { client: item.client.name, project: item.project.name })}
                  </div>
                )}
              </TableCell>
              <TableCell>
                <StatusBadge status={item.status} />
              </TableCell>
              <TableCell
                className="hidden max-w-32 truncate text-muted-foreground xl:table-cell"
                title={item.lead?.display_name}
              >
                {item.lead?.display_name ?? "—"}
              </TableCell>
              <TableCell className="text-muted-foreground">
                <When iso={whenOf(item)} />
              </TableCell>
              <TableCell className="pr-4 text-right">
                {item.archived_at ? null : <InterviewAction interview={item} meId={meId} />}
              </TableCell>
            </ClickableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
