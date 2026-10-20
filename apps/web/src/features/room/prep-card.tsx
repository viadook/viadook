"use client";

import { VideoTrack } from "@livekit/components-react";
import { useMutation } from "@tanstack/react-query";
import { Check, Link2, LoaderCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { interviewsIssueRespondentLink } from "@/api/generated/sdk.gen";
import type { RespondentLinkIssued, SourceOut } from "@/api/generated/types.gen";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyField } from "@/components/copy-field";
import { SourceIcon } from "@/components/source-icon";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { AudioControl, useTiles } from "./stage";
import { useRoomErrorMessage } from "./use-room-error";

interface PrepCardProps {
  interviewId: string;
  sources: SourceOut[];
  allLive: boolean;
  /** Подключение к комнате готово: можно показывать свою камеру и звук. */
  hasRoom: boolean;
}

/** Ожидание респондента вместо сцены: чек-лист источников, новая ссылка и проверка своей камеры. */
export function PrepCard({ interviewId, sources, allLive, hasRoom }: PrepCardProps) {
  const t = useTranslations("room.prep");
  const tn = useTranslations("room");

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <Card className="mx-auto w-full max-w-5xl" data-testid="prep-card">
        <CardHeader>
          <CardTitle role="heading" aria-level={2}>
            {t("title")}
          </CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6 md:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="flex min-w-0 flex-col gap-5">
            <ul className="flex flex-col gap-2" aria-label={tn("sourcesTitle")}>
              {sources.length === 0 ? (
                <li className="text-sm text-muted-foreground">{tn("actions.startWaiting")}</li>
              ) : (
                sources.map((source) => (
                  <li
                    key={`${source.device}:${source.source}`}
                    data-testid={`prep-source-${source.source}`}
                    data-state={source.state}
                    className="flex items-center gap-3 rounded-md border px-3 py-2 text-sm"
                  >
                    <SourceIcon source={source.source} className="text-muted-foreground" />
                    <span className="flex-1 font-medium">{tn(`sourceName.${source.source}`)}</span>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5",
                        source.state === "live" ? "text-status-live" : "text-muted-foreground",
                        source.state === "lost" && "text-destructive",
                      )}
                    >
                      {source.state === "live" ? <Check aria-hidden="true" className="size-4" /> : null}
                      {source.state === "live"
                        ? t("on")
                        : source.state === "lost"
                          ? tn("sourceState.lost")
                          : t("waiting")}
                    </span>
                  </li>
                ))
              )}
            </ul>

            <p
              role="status"
              data-testid="prep-ready"
              className={cn(
                "rounded-md px-3 py-2 text-sm",
                allLive
                  ? "bg-status-live-soft font-medium text-foreground"
                  : "bg-muted text-muted-foreground",
              )}
            >
              {allLive ? t("ready") : t("notReady")}
            </p>

            <LinkBlock interviewId={interviewId} />
          </div>

          <div className="flex flex-col gap-2">
            {hasRoom ? <SelfPreview /> : <PreviewPlaceholder />}
            <p className="text-xs text-muted-foreground">{t("selfPreview")}</p>
            {hasRoom ? <AudioControl /> : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function PreviewPlaceholder() {
  const t = useTranslations("room.prep");
  return (
    <div className="flex aspect-video w-full items-center justify-center gap-2 rounded-md border bg-sidebar text-xs text-sidebar-foreground">
      <LoaderCircle aria-hidden="true" className="size-4" />
      {t("selfLoading")}
    </div>
  );
}

/** Своя камера: ведущий видит, что картинка идёт, до начала интервью. */
function SelfPreview() {
  const mine = useTiles().find((tile) => tile.local);
  if (!mine) return <PreviewPlaceholder />;
  return (
    <div className="aspect-video w-full overflow-hidden rounded-md border bg-sidebar">
      <VideoTrack trackRef={mine.ref} className="size-full object-cover" />
    </div>
  );
}

/** Новая ссылка для респондента: показывается один раз и сразу копируется в буфер обмена. */
function LinkBlock({ interviewId }: { interviewId: string }) {
  const t = useTranslations("room.prep.link");
  const errorMessage = useRoomErrorMessage();
  const [confirming, setConfirming] = useState(false);
  const [issued, setIssued] = useState<RespondentLinkIssued | null>(null);

  const issue = useMutation({
    mutationFn: async () =>
      (await interviewsIssueRespondentLink({ path: { interview_id: interviewId }, throwOnError: true })).data,
    onSuccess: async (result) => {
      setIssued(result);
      setConfirming(false);
      try {
        await navigator.clipboard.writeText(result.url);
        toast.success(t("copied"));
      } catch {
        toast.error(t("copyFailed"));
      }
    },
  });

  return (
    <section aria-label={t("title")} className="flex flex-col gap-3 border-t pt-4">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold">{t("title")}</h3>
        <p className="text-sm text-muted-foreground">{t("warning")}</p>
      </div>
      {issued ? (
        <div className="flex flex-col gap-2">
          <CopyField label={t("urlLabel")} value={issued.url} />
          <p className="text-xs text-muted-foreground">{t("once")}</p>
        </div>
      ) : null}
      {issue.isError && !confirming ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{errorMessage(issue.error)}</AlertDescription>
        </Alert>
      ) : null}
      <Button type="button" variant="outline" className="w-fit" onClick={() => setConfirming(true)}>
        <Link2 aria-hidden="true" />
        {t("copy")}
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          setConfirming(open);
          if (!open) issue.reset();
        }}
        title={t("confirmTitle")}
        description={t("confirmDescription")}
        confirmLabel={t("confirm")}
        pending={issue.isPending}
        error={issue.isError ? errorMessage(issue.error) : null}
        onConfirm={() => issue.mutate()}
      />
    </section>
  );
}
