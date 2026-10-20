"use client";

import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import type { InterviewDetail } from "@/api/generated/types.gen";
import { StatusPill } from "@/components/status-pill";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type PreparationItem, preparationItems } from "@/features/interviews/preparation";
import { useDeviceProfiles } from "@/features/interviews/queries";
import type { RespondentLinkController } from "@/features/interviews/use-respondent-link";
import { useFormatDate } from "@/lib/use-format-date";

/** Чек-лист «Подготовка»: что осталось сделать до открытия комнаты. */
export function PreparationCard({
  interview,
  link,
}: {
  interview: InterviewDetail;
  link: RespondentLinkController;
}) {
  const t = useTranslations("interviews.card.prep");
  const tl = useTranslations("interviews.link");
  const formatDate = useFormatDate();
  const profiles = useDeviceProfiles();
  const profileTitle =
    profiles.data?.find((profile) => profile.key === interview.device_profile_key)?.title ??
    interview.device_profile_key;

  function label(item: PreparationItem) {
    switch (item.id) {
      case "script":
        return item.stageCount > 0 ? t("script", { count: item.stageCount }) : t("scriptNone");
      case "profile":
        return t("profile", { title: profileTitle });
      case "link":
        if (item.state === "active" && item.expiresAt) {
          return t("linkActive", { date: formatDate(item.expiresAt) });
        }
        return item.state === "expired" ? t("linkExpired") : t("linkNone");
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t("title")}
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col divide-y divide-border">
          {preparationItems(interview).map((item) => (
            <li key={item.id} className="flex min-h-12 items-center gap-3 py-2 text-sm first:pt-0 last:pb-0">
              {item.done ? (
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-status-live-soft text-status-live">
                  <Check aria-hidden="true" className="size-3.5" />
                  <span className="sr-only">{t("done")}</span>
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className="size-5 shrink-0 rounded-full border-2 border-status-planned"
                />
              )}
              <span className="min-w-0 flex-1">{label(item)}</span>
              {!item.done && <StatusPill tone="paused">{t("todo")}</StatusPill>}
              {item.id === "link" && !item.done && !link.closed && (
                <Button size="sm" onClick={() => link.issue.mutate()} disabled={link.issue.isPending}>
                  {tl("issue")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
