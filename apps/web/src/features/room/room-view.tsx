"use client";

import { RoomContext } from "@livekit/components-react";
import { useMutation } from "@tanstack/react-query";
import { ConnectionState } from "livekit-client";
import { Pause } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { roomFinish, roomStart } from "@/api/generated/sdk.gen";
import type { InterviewDetail, InterviewerStateOut } from "@/api/generated/types.gen";
import { Timecode } from "@/components/timecode";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useLivekitRoom } from "@/features/livekit/use-livekit-room";
import { useMicrophoneStateWatch } from "@/features/livekit/use-microphone-state-watch";
import { interviewerTransport } from "@/features/recording/transports";
import { useLocalRecording } from "@/features/recording/use-local-recording";
import { ApiError } from "@/lib/api";
import { PrepCard } from "./prep-card";
import { useRefreshRoom, useRoomToken } from "./room-api";
import { RoomTopBar } from "./room-top-bar";
import { useReasonText } from "./source-chips";
import { Stage } from "./stage";
import {
  canStartInterview,
  formatElapsed,
  lowerFirst,
  missingSources,
  pauseReasonItems,
  roomActions,
  uniqueTexts,
} from "./timeline";
import { TimelinePanel } from "./timeline-panel";
import { useRoomErrorMessage } from "./use-room-error";
import { useServerNow } from "./use-server-now";

/** Что интервьюер пишет у себя: экран у него не публикуется. */
const LOCAL_SOURCES = ["camera", "microphone"];

interface RoomViewProps {
  interviewId: string;
  interview: InterviewDetail;
  state: InterviewerStateOut;
}

/** Рабочая комната ведущего: верхняя панель, метки и лента слева, сцена потоков справа — всё в одном экране. */
export function RoomView({ interviewId, interview, state }: RoomViewProps) {
  const t = useTranslations("room");
  const router = useRouter();
  const errorMessage = useRoomErrorMessage();
  const refresh = useRefreshRoom(interviewId);
  const actions = roomActions(state.status);
  const nowMs = useServerNow(state.server_time);

  const tokenQuery = useRoomToken(interviewId, actions.canConnect);
  const token = tokenQuery.data;
  const credentials = useMemo(() => (token ? { url: token.url, token: token.token } : null), [token]);
  const refetchToken = tokenQuery.refetch;
  const onConnectFailed = useCallback(() => void refetchToken(), [refetchToken]);
  const { room, connectionState } = useLivekitRoom({ credentials, onConnectFailed });
  const connected = connectionState === ConnectionState.Connected;
  useMicrophoneStateWatch(
    connected && (state.status === "running" || state.status === "paused") ? room : null,
    interviewId,
  );

  // Запись камеры и микрофона на этом компьютере: качество источника не зависит от канала
  const uploadTransport = useMemo(() => interviewerTransport(interviewId), [interviewId]);
  useLocalRecording({
    room,
    sources: LOCAL_SOURCES,
    recording: state.status === "running",
    finished: state.status === "finished",
    scope: `interviewer:${interviewId}`,
    transport: uploadTransport,
  });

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
  const startHint =
    state.sources.length === 0 || missing.length === state.sources.length
      ? t("actions.startWaiting")
      : t("actions.startBlocked", { missing: missingNames });
  const allLive = state.sources.length > 0 && missing.length === 0;

  const connectionNote = (() => {
    if (tokenQuery.isError) return t("connection.failed");
    if (connectionState === ConnectionState.Reconnecting) return t("connection.reconnecting");
    if (!connected) return t("connection.connecting");
    return null;
  })();

  const notices = (
    <>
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
    </>
  );
  const hasNotices = Boolean(connectionNote) || devicesFailed || start.isError || finish.isError;

  const waiting = state.status === "waiting";
  const pauseBanner = state.status === "paused" ? <PauseBanner state={state} /> : null;

  return (
    <div className="flex h-full flex-col" data-testid="room">
      <RoomTopBar
        interviewId={interviewId}
        room={room}
        title={interview.title}
        status={state.status}
        startedAt={state.started_at}
        nowMs={nowMs}
        sources={state.sources}
        actions={actions}
        canStart={canStart}
        startHint={startHint}
        starting={start.isPending}
        finishing={finish.isPending}
        onStart={() => start.mutate()}
        onFinish={() => finish.mutate()}
      />
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(340px,400px)_1fr]">
        <aside className="min-h-0 border-r bg-card" aria-label={t("timeline.title")}>
          <TimelinePanel
            interviewId={interviewId}
            stages={interview.stages}
            marks={state.marks}
            events={state.events}
            startedAt={state.started_at}
            nowMs={nowMs}
            canMark={actions.canMark}
            onChanged={refresh}
          />
        </aside>
        <div className="flex min-h-0 min-w-0 flex-col">
          {hasNotices ? <div className="flex flex-col gap-2 px-4 pt-4">{notices}</div> : null}
          {room ? (
            <RoomContext.Provider value={room}>
              {waiting ? (
                <PrepCard interviewId={interviewId} sources={state.sources} allLive={allLive} hasRoom />
              ) : (
                <Stage sources={state.sources} overlay={pauseBanner} />
              )}
            </RoomContext.Provider>
          ) : waiting ? (
            <PrepCard interviewId={interviewId} sources={state.sources} allLive={allLive} hasRoom={false} />
          ) : (
            <div className="relative flex min-h-0 flex-1 p-4">
              {pauseBanner ? <div className="absolute inset-x-4 top-4">{pauseBanner}</div> : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PauseBanner({ state }: { state: InterviewerStateOut }) {
  const t = useTranslations("room.pause");
  const reasonText = useReasonText();
  const items = pauseReasonItems(state.pause, state.sources);
  const reason = uniqueTexts(items.map((item) => lowerFirst(reasonText(item)))).join("; ");
  const since = state.pause?.since ? formatElapsed(state.pause.since, state.started_at) : null;
  return (
    <div
      role="alert"
      data-testid="pause-banner"
      className="flex items-start gap-3 rounded-lg border-2 border-status-paused bg-status-paused-soft px-4 py-3 text-foreground"
    >
      <Pause aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
      <div className="flex flex-col gap-0.5">
        <p className="text-base font-semibold">
          {t("banner", { reason })}
          {since ? (
            <>
              {" · "}
              {t.rich("since", {
                time: since,
                tc: (chunks) => <Timecode className="text-sm">{chunks}</Timecode>,
              })}
            </>
          ) : null}
        </p>
        <p className="text-sm text-muted-foreground">{t("hint")}</p>
      </div>
    </div>
  );
}
