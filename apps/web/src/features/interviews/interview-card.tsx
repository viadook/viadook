"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { InterviewDetail } from "@/api/generated/types.gen";
import { ArchiveButton } from "@/components/archive-button";
import { PageHeader } from "@/components/empty-state";
import { ErrorAlert, ListSkeleton } from "@/components/query-states";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useMe } from "@/features/auth/queries";
import { useIsAdmin } from "@/features/auth/use-is-admin";
import { InterviewAction } from "@/features/interviews/interview-action";
import { InterviewScriptSection } from "@/features/interviews/interview-script-section";
import { interviewsApi, interviewsKey, useDeviceProfiles, useInterview } from "@/features/interviews/queries";
import { RespondentLinkSection } from "@/features/interviews/respondent-link-section";
import { StatusBadge } from "@/features/interviews/status-badge";
import { useFormatDateTime } from "@/lib/use-format-date";

type DeviceSources = { device: string; sources: string[] };

function readDevices(requiredSources: InterviewDetail["required_sources"]): DeviceSources[] {
  const devices = requiredSources.devices;
  if (!Array.isArray(devices)) return [];
  return devices.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const { device, sources } = entry as { device?: unknown; sources?: unknown };
    if (typeof device !== "string" || !Array.isArray(sources)) return [];
    return [{ device, sources: sources.filter((s): s is string => typeof s === "string") }];
  });
}

function ProfileSection({ interview }: { interview: InterviewDetail }) {
  const t = useTranslations("interviews.profile");
  const profiles = useDeviceProfiles();
  const title =
    profiles.data?.find((profile) => profile.key === interview.device_profile_key)?.title ??
    interview.device_profile_key;
  const devices = readDevices(interview.required_sources);

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t("title")}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <p>
          <span className="text-muted-foreground">{t("profile")}: </span>
          {title}
        </p>
        <div>
          <p className="mb-1 text-muted-foreground">{t("requiredSources")}</p>
          <ul className="flex flex-col gap-1">
            {devices.map((entry) => (
              <li key={entry.device}>
                <span className="font-medium">{t(`device.${entry.device}`)}</span>
                {": "}
                {entry.sources.map((source) => t(`source.${source}`)).join(", ")}
              </li>
            ))}
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}

export function InterviewCard({ id }: { id: string }) {
  const t = useTranslations("interviews.card");
  const interview = useInterview(id);
  const me = useMe();
  const isAdmin = useIsAdmin();
  const formatDateTime = useFormatDateTime();

  if (interview.isPending) return <ListSkeleton rows={5} />;
  if (interview.isError) return <ErrorAlert error={interview.error} onRetry={() => interview.refetch()} />;

  const data = interview.data;
  const archived = data.archived_at !== null;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <div className="flex flex-col gap-2">
        <PageHeader title={data.title} />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
          <StatusBadge status={data.status} />
          {archived && <Badge variant="secondary">{t("archived")}</Badge>}
          <span>
            <Link href={`/clients/${data.client.id}`} className="hover:underline">
              {data.client.name}
            </Link>
            {" → "}
            <Link href={`/projects/${data.project.id}`} className="hover:underline">
              {data.project.name}
            </Link>
          </span>
          <span>{t("lead", { name: data.lead?.display_name ?? t("noLead") })}</span>
          <span>{t("createdAt", { date: formatDateTime(data.created_at) })}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!archived && <InterviewAction interview={data} meId={me.data?.user.id} size="default" onCard />}
          {isAdmin && (
            <ArchiveButton
              archived={archived}
              archive={() => interviewsApi.archive(data.id)}
              unarchive={() => interviewsApi.unarchive(data.id)}
              invalidate={[interviewsKey]}
              namespace="interviews.archive"
            />
          )}
        </div>
      </div>
      <InterviewScriptSection key={data.id} interview={data} />
      <ProfileSection interview={data} />
      <RespondentLinkSection interview={data} />
    </div>
  );
}
