"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { InterviewDetail } from "@/api/generated/types.gen";
import { Timecode } from "@/components/timecode";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { readDevices } from "@/features/interviews/device-sources";
import { useDeviceProfiles } from "@/features/interviews/queries";
import { SourcesLine } from "@/features/interviews/sources-line";
import { StatusBadge } from "@/features/interviews/status-badge";
import { useFormatDateTime } from "@/lib/use-format-date";

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm">{children}</dd>
    </div>
  );
}

/** Боковая карточка «Детали»: список «ключ — значение» по интервью. */
export function InterviewDetailsCard({ interview }: { interview: InterviewDetail }) {
  const t = useTranslations("interviews.card.details");
  const tc = useTranslations("common");
  const formatDateTime = useFormatDateTime();
  const profiles = useDeviceProfiles();
  const profileTitle =
    profiles.data?.find((profile) => profile.key === interview.device_profile_key)?.title ??
    interview.device_profile_key;

  const date = (iso: string | null) => (iso ? <Timecode>{formatDateTime(iso)}</Timecode> : tc("empty"));

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t("title")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="flex flex-col gap-3">
          <Detail label={t("status")}>
            <StatusBadge status={interview.status} />
          </Detail>
          <Detail label={t("lead")}>{interview.lead?.display_name ?? tc("empty")}</Detail>
          <Detail label={t("client")}>
            <Link href={`/clients/${interview.client.id}`} className="rounded-sm hover:underline">
              {interview.client.name}
            </Link>
          </Detail>
          <Detail label={t("project")}>
            <Link href={`/projects/${interview.project.id}`} className="rounded-sm hover:underline">
              {interview.project.name}
            </Link>
          </Detail>
          <Detail label={t("profile")}>{profileTitle}</Detail>
          <Detail label={t("sources")}>
            <SourcesLine devices={readDevices(interview.required_sources)} />
          </Detail>
          <Detail label={t("createdAt")}>{date(interview.created_at)}</Detail>
          <Detail label={t("startedAt")}>{date(interview.started_at)}</Detail>
          <Detail label={t("endedAt")}>{date(interview.ended_at)}</Detail>
        </dl>
      </CardContent>
    </Card>
  );
}
