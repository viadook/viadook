"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { InterviewItem } from "@/api/generated/types.gen";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { InterviewAction } from "@/features/interviews/interview-action";
import { StatusBadge } from "@/features/interviews/status-badge";
import { useFormatDateTime } from "@/lib/use-format-date";

export function InterviewsTable({ items, meId }: { items: InterviewItem[]; meId: string | undefined }) {
  const t = useTranslations("interviews.table");
  const formatDateTime = useFormatDateTime();

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("title")}</TableHead>
          <TableHead>{t("clientProject")}</TableHead>
          <TableHead>{t("status")}</TableHead>
          <TableHead>{t("lead")}</TableHead>
          <TableHead>{t("createdAt")}</TableHead>
          <TableHead>
            <span className="sr-only">{t("actions")}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((item) => (
          <TableRow key={item.id}>
            <TableCell className="max-w-64 font-medium whitespace-normal">
              <Link href={`/interviews/${item.id}`} className="hover:underline">
                {item.title}
              </Link>
              {item.archived_at && (
                <Badge variant="secondary" className="ml-2">
                  {t("archived")}
                </Badge>
              )}
            </TableCell>
            <TableCell className="whitespace-normal text-muted-foreground">
              <Link href={`/clients/${item.client.id}`} className="hover:underline">
                {item.client.name}
              </Link>
              {" → "}
              <Link href={`/projects/${item.project.id}`} className="hover:underline">
                {item.project.name}
              </Link>
            </TableCell>
            <TableCell>
              <StatusBadge status={item.status} />
            </TableCell>
            <TableCell className="whitespace-normal text-muted-foreground">
              {item.lead?.display_name ?? "—"}
            </TableCell>
            <TableCell className="whitespace-normal text-muted-foreground">
              {formatDateTime(item.created_at)}
            </TableCell>
            <TableCell className="text-right whitespace-normal">
              {item.archived_at ? null : <InterviewAction interview={item} meId={meId} />}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
