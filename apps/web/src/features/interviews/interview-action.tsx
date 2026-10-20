"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { InterviewStatus } from "@/api/generated/types.gen";
import { Button } from "@/components/ui/button";

type Props = {
  interview: {
    id: string;
    status: InterviewStatus;
    lead: { id: string; display_name: string } | null;
  };
  /** Текущий пользователь; нужен, чтобы отличить «моё» ведение от чужого. */
  meId: string | undefined;
  size?: "default" | "sm";
  /** На карточке: «Открыть» не нужно (мы уже там), для planned ведём в комнату, «Результаты» — главное действие. */
  onCard?: boolean;
};

/**
 * Главное действие по статусу: planned → карточка, идёт → комната (только ведущему) или подпись «Ведёт: …»,
 * finished → результаты. Сами страницы комнаты и результатов делают другие задачи.
 */
export function InterviewAction({ interview, meId, size = "sm", onCard = false }: Props) {
  const t = useTranslations("interviews.action");
  const { id, status, lead } = interview;

  if (status === "finished") {
    return (
      <Button asChild variant={onCard ? "default" : "outline"} size={size}>
        <Link href={`/interviews/${id}/results`}>{t("results")}</Link>
      </Button>
    );
  }
  if (status === "planned" && onCard) {
    return (
      <Button asChild size={size}>
        <Link href={`/interviews/${id}/room`}>{t("openRoom")}</Link>
      </Button>
    );
  }
  if (status === "planned" || !lead) {
    return (
      <Button asChild variant="outline" size={size}>
        <Link href={`/interviews/${id}`}>{t("open")}</Link>
      </Button>
    );
  }
  if (lead.id === meId) {
    return (
      <Button asChild size={size}>
        <Link href={`/interviews/${id}/room`}>{t("enterRoom")}</Link>
      </Button>
    );
  }
  const ledBy = t("ledBy", { name: lead.display_name });
  return (
    <span className="block truncate text-sm text-muted-foreground" title={ledBy}>
      {ledBy}
    </span>
  );
}
