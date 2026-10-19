"use client";

import { RoomContext } from "@livekit/components-react";
import { useMutation } from "@tanstack/react-query";
import { ConnectionState } from "livekit-client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { roomFinish, roomStart } from "@/api/generated/sdk.gen";
import type { InterviewDetail, InterviewerStateOut } from "@/api/generated/types.gen";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useLivekitRoom } from "@/features/livekit/use-livekit-room";
import { ApiError } from "@/lib/api";
import { AudioPicker, Gallery } from "./gallery";
import { useRefreshRoom, useRoomToken } from "./room-api";
import { SourceChips, useReasonText } from "./source-chips";
import { canStartInterview, formatElapsed, missingSources, roomActions } from "./timeline";
import { TimelinePanel } from "./timeline-panel";
import { useRoomErrorMessage } from "./use-room-error";

interface RoomViewProps {
  interviewId: string;
  interview: InterviewDetail;
  state: InterviewerStateOut;
}

/** Рабочая комната ведущего: таймлайн слева, галерея потоков справа. */
export function RoomView({ interviewId, interview, state }: RoomViewProps) {
  const t = useTranslations("room");
  const router = useRouter();
  const errorMessage = useRoomErrorMessage();
  const refresh = useRefreshRoom(interviewId);
  const actions = roomActions(state.status);

  const tokenQuery = useRoomToken(interviewId, actions.canConnect);
  const token = tokenQuery.data;
  const credentials = useMemo(() => (token ? { url: token.url, token: token.token } : null), [token]);
  const refetchToken = tokenQuery.refetch;
  const onConnectFailed = useCallback(() => void refetchToken(), [refetchToken]);
  const { room, connectionState } = useLivekitRoom({ credentials, onConnectFailed });
  const connected = connectionState === ConnectionState.Connected;

  const [devicesFailed, setDevicesFailed] = useState(false);
  useEffect(() => {
    if (!room || !connected) return;
    let cancelled = false;
    (async () => {
      // По очереди: параллельные getUserMedia камеры и микрофона в Chrome с фейковыми устройствами
      // обрывают видеодорожку.
      let failed = false;
      for (const enable of [
        () => room.localParticipant.setCameraEnabled(true),
        () => room.localParticipant.setMicrophoneEnabled(true),
      ]) {
        try {
          await enable();
        } catch {
          failed = true;
        }
      }
      if (!cancelled && failed) setDevicesFailed(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [room, connected]);

  const start = useMutation({
    mutationFn: async () =>
      (await roomStart({ path: { interview_id: interviewId }, throwOnError: true })).data,
    onSuccess: refresh,
    onError: refresh,
  });
  const finish = useMutation({
    mutationFn: async () =>
      (await roomFinish({ path: { interview_id: interviewId }, throwOnError: true })).data,
    onSuccess: () => {
      refresh();
      router.push(`/interviews/${interviewId}/results`);
    },
  });

  const missing = missingSources(state.sources);
  const canStart = canStartInterview(state.status, state.sources);
  const missingNames = missing.map((s) => t(`sourceNameLower.${s}`)).join(", ");

  const connectionNote = (() => {
    if (tokenQuery.isError) return t("connection.failed");
    if (connectionState === ConnectionState.Reconnecting) return t("connection.reconnecting");
    if (!connected) return t("connection.connecting");
    return null;
  })();

  const media = room ? (
    <RoomContext.Provider value={room}>
      <div className="flex flex-col gap-4">
        <Gallery sources={state.sources} />
        <AudioPicker />
      </div>
    </RoomContext.Provider>
  ) : null;

  return (
    <div className="flex flex-col gap-4" data-testid="room">
      <RoomHeader state={state} title={interview.title} interviewId={interviewId} />
      {state.status === "paused" ? <PauseBanner state={state} /> : null}
      {connectionNote ? (
        <Alert role="status">
          <AlertDescription>{connectionNote}</AlertDescription>
        </Alert>
      ) : null}
      {devicesFailed ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{t("connection.devices")}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-6 lg:flex-row">
        <aside className="flex w-full shrink-0 flex-col gap-4 lg:w-90">
          <TimelinePanel
            interviewId={interviewId}
            stages={interview.stages}
            marks={state.marks}
            events={state.events}
            startedAt={state.started_at}
            canMark={actions.canMark}
            onChanged={refresh}
          />
        </aside>

        <section className="flex min-w-0 flex-1 flex-col gap-4" aria-label={t("gallery.title")}>
          <SourceChips sources={state.sources} />
          <div className="flex flex-wrap items-center gap-3">
            {actions.canStart ? (
              <Button onClick={() => start.mutate()} disabled={!canStart || start.isPending}>
                {start.isPending ? t("actions.starting") : t("actions.start")}
              </Button>
            ) : null}
            {actions.canFinish ? (
              <Dialog>
                <DialogTrigger asChild>
                  <Button variant="outline" disabled={finish.isPending}>
                    {finish.isPending ? t("actions.finishing") : t("actions.finish")}
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>{t("finishDialog.title")}</DialogTitle>
                    <DialogDescription>{t("finishDialog.description")}</DialogDescription>
                  </DialogHeader>
                  <DialogFooter>
                    <DialogClose asChild>
                      <Button variant="outline">{t("finishDialog.cancel")}</Button>
                    </DialogClose>
                    <DialogClose asChild>
                      <Button variant="destructive" onClick={() => finish.mutate()}>
                        {t("finishDialog.confirm")}
                      </Button>
                    </DialogClose>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            ) : null}
            {actions.canStart && !canStart ? (
              <span className="text-sm text-muted-foreground" data-testid="start-hint">
                {state.sources.length === 0 || missing.length === state.sources.length
                  ? t("actions.startWaiting")
                  : t("actions.startBlocked", { missing: missingNames })}
              </span>
            ) : null}
          </div>
          {start.isError ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription>
                {start.error instanceof ApiError && start.error.code === "source_missing" && missingNames
                  ? t("actions.startMissing", { missing: missingNames })
                  : errorMessage(start.error)}
              </AlertDescription>
            </Alert>
          ) : null}
          {finish.isError ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{errorMessage(finish.error)}</AlertDescription>
            </Alert>
          ) : null}
          {media}
        </section>
      </div>
    </div>
  );
}

function RoomHeader({
  state,
  title,
  interviewId,
}: {
  state: InterviewerStateOut;
  title: string;
  interviewId: string;
}) {
  const t = useTranslations("room");
  const actions = roomActions(state.status);
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">
          {t("title")} · {t(`status.${state.status}`)}
        </p>
      </div>
      <div className="flex items-center gap-4">
        {actions.recording ? (
          <span
            className="inline-flex items-center gap-2 text-sm font-medium"
            data-testid="recording-indicator"
          >
            <span aria-hidden="true" className="size-2.5 rounded-full bg-destructive" />
            {t("recording")}
          </span>
        ) : null}
        <Link className="text-sm underline-offset-4 hover:underline" href={`/interviews/${interviewId}`}>
          {t("back")}
        </Link>
      </div>
    </header>
  );
}

function PauseBanner({ state }: { state: InterviewerStateOut }) {
  const t = useTranslations("room");
  const reasonText = useReasonText();
  const lost = state.pause?.lost.length ? state.pause.lost : state.sources.filter((s) => s.state !== "live");
  const reason = lost.map((item) => reasonText(item)).join("; ");
  const since = state.pause?.since ? formatElapsed(state.pause.since, state.started_at) : null;
  return (
    <Alert
      role="alert"
      className="border-2 border-status-paused bg-status-paused/10"
      data-testid="pause-banner"
    >
      <AlertDescription className="text-foreground">
        <p className="text-base font-semibold">{t("pause.banner", { reason })}</p>
        <p className="text-sm text-muted-foreground">
          {since ? `${t("pause.since", { time: since })}. ` : ""}
          {t("pause.hint")}
        </p>
      </AlertDescription>
    </Alert>
  );
}
