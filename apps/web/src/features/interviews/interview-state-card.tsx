"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { InterviewDetail } from "@/api/generated/types.gen";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

/** Состояние интервью, которое уже не планируется: кто ведёт, либо краткий итог и переход к результатам. */
export function InterviewStateCard({ interview }: { interview: InterviewDetail }) {
  const t = useTranslations("interviews.card.state");
  const name = interview.lead?.display_name ?? t("noLead");

  const text =
    interview.archived_at !== null
      ? t("archived")
      : interview.status === "finished"
        ? t("finished")
        : interview.status === "waiting"
          ? t("waiting", { name })
          : interview.status === "paused"
            ? t("paused", { name })
            : t("running", { name });

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t("title")}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3">
        <p className="max-w-prose text-sm">{text}</p>
        {interview.status === "finished" && (
          <Button asChild variant="outline">
            <Link href={`/interviews/${interview.id}/results`}>{t("openResults")}</Link>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
