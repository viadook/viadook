"use client";

import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { roomOpenRoom } from "@/api/generated/sdk.gen";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/features/auth/queries";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { cn } from "@/lib/utils";
import { useRefreshRoom, useRoomInterview, useRoomState } from "./room-api";
import { RoomView } from "./room-view";

function Notice({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <h1 className="text-2xl font-semibold">{title}</h1>
      {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      {children}
    </div>
  );
}

/** Страница `/interviews/[id]/room`: открыть комнату, а дальше — рабочая комната ведущего. */
export function RoomPage({ interviewId }: { interviewId: string }) {
  const t = useTranslations("room");
  const errorMessage = useApiErrorMessage();
  const me = useMe();
  const interview = useRoomInterview(interviewId);
  const state = useRoomState(interviewId);
  const refresh = useRefreshRoom(interviewId);

  const open = useMutation({
    mutationFn: async () =>
      (await roomOpenRoom({ path: { interview_id: interviewId }, throwOnError: true })).data,
    onSuccess: refresh,
  });

  const backLink = (
    <Link href={`/interviews/${interviewId}`} className={cn(buttonVariants({ variant: "outline" }), "w-fit")}>
      {t("back")}
    </Link>
  );

  const failure = interview.error ?? state.error;
  if (failure && !state.data) {
    return (
      <Alert variant="destructive" role="alert" className="max-w-xl">
        <AlertDescription className="flex flex-col gap-3">
          {errorMessage(failure)}
          {backLink}
        </AlertDescription>
      </Alert>
    );
  }

  if (!state.data || !interview.data || !me.data) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  const current = state.data;
  const title = interview.data.title;

  if (current.status === "finished") {
    return (
      <Notice title={t("finishedTitle")} description={title}>
        <Link
          href={`/interviews/${interviewId}/results`}
          className={cn(buttonVariants({ variant: "default" }), "w-fit")}
        >
          {t("results")}
        </Link>
      </Notice>
    );
  }

  if (current.status === "planned") {
    return (
      <Notice title={title} description={t("openHint")}>
        {open.isError ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{errorMessage(open.error)}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex gap-3">
          <Button onClick={() => open.mutate()} disabled={open.isPending}>
            {open.isPending ? t("opening") : t("open")}
          </Button>
          {backLink}
        </div>
      </Notice>
    );
  }

  const isLead = current.lead?.id === me.data.user.id;
  if (!isLead) {
    return (
      <Notice title={t("notLead", { name: current.lead?.name ?? "—" })} description={t("notLeadHint")}>
        {backLink}
      </Notice>
    );
  }

  return <RoomView interviewId={interviewId} interview={interview.data} state={current} />;
}
