"use client";

import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { roomOpenRoom } from "@/api/generated/sdk.gen";
import { PageHeader } from "@/components/page-header";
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
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-xl flex-col gap-4 px-6 py-10">
        <PageHeader title={title} description={description} className="mb-0" />
        {children}
      </div>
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
      <div className="mx-auto max-w-xl px-6 py-10">
        <Alert variant="destructive" role="alert">
          <AlertDescription className="flex flex-col gap-3">
            {errorMessage(failure)}
            {backLink}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (!state.data || !interview.data || !me.data) {
    return (
      <div className="flex h-full flex-col" aria-busy="true">
        <Skeleton className="h-14 w-full rounded-none" />
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(340px,400px)_1fr] gap-4 p-4">
          <Skeleton className="h-full w-full" />
          <Skeleton className="h-full w-full" />
        </div>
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
        <div className="flex flex-wrap gap-3">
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
