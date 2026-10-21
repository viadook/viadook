"use client";

import { RoomContext } from "@livekit/components-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ConnectionState } from "livekit-client";
import { CircleCheck, Hourglass, Link2Off, UploadCloud } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RespondentLinkInfoOut, Source } from "@/api/generated/types.gen";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { classifyEnableError, type EnableFailure, enableSource } from "@/features/livekit/sources";
import { useLivekitRoom } from "@/features/livekit/use-livekit-room";
import { useSourceWatch } from "@/features/livekit/use-source-watch";
import { respondentTransport } from "@/features/recording/transports";
import { useLocalRecording } from "@/features/recording/use-local-recording";
import { formatBytes } from "@/features/results/timeline";
import { ApiError } from "@/lib/api";
import { CheckSteps } from "./check-steps";
import { CallStage, InterviewerAudio, InterviewerVideo } from "./local-preview";
import {
  fetchRoomToken,
  fetchState,
  roomTokenQueryKey,
  sendSourceReport,
  stateQueryKey,
} from "./respondent-api";
import { MessageScreen } from "./screens";
import { RespondentShell } from "./shell";
import { PausePanel, ReadyCard, RunningCard } from "./status-screens";
import { selectRespondentView, sourceStateOf, wizardSteps } from "./wizard";

const STATE_POLL_MS = 1000;
const ROOM_POLL_MS = 2000;

interface SessionViewProps {
  info: RespondentLinkInfoOut;
  /** Токен ссылки: по нему на устройстве находятся недосланные куски записи. */
  linkToken: string;
  sessionToken: string;
  /** Сессия недействительна (не «заменена»): вернуться к согласию. */
  onSessionLost: () => void;
}

/** Живая часть респондента: серверное состояние, комната LiveKit, мастер, пауза, конец. */
export function SessionView({ info, linkToken, sessionToken, onSessionLost }: SessionViewProps) {
  const t = useTranslations("respondent");
  const queryClient = useQueryClient();

  const stateQuery = useQuery({
    queryKey: stateQueryKey(sessionToken),
    queryFn: () => fetchState(sessionToken),
    refetchInterval: (query) => (query.state.data?.status === "finished" ? false : STATE_POLL_MS),
    refetchIntervalInBackground: true,
    retry: false,
  });
  const state = stateQuery.data;
  const finished = state?.status === "finished";

  const stateError = stateQuery.error instanceof ApiError ? stateQuery.error : null;
  const superseded = stateError?.status === 401 && stateError.code === "session_superseded";
  const sessionInvalid = stateError?.status === 401 && !superseded;
  useEffect(() => {
    if (sessionInvalid) onSessionLost();
  }, [sessionInvalid, onSessionLost]);

  const tokenQuery = useQuery({
    queryKey: roomTokenQueryKey(sessionToken),
    queryFn: () => fetchRoomToken(sessionToken),
    enabled: !finished && !superseded && !sessionInvalid,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    refetchInterval: (query) =>
      query.state.error instanceof ApiError && query.state.error.code === "room_not_open"
        ? ROOM_POLL_MS
        : false,
  });

  const refreshRoomToken = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: roomTokenQueryKey(sessionToken) });
  }, [queryClient, sessionToken]);

  const roomToken = tokenQuery.data;
  const credentials = useMemo(
    () => (finished || superseded || !roomToken ? null : { url: roomToken.url, token: roomToken.token }),
    [finished, superseded, roomToken],
  );
  const { room, connectionState } = useLivekitRoom({ credentials, onConnectFailed: refreshRoomToken });
  const connected = connectionState === ConnectionState.Connected;

  useSourceWatch(room, (source, reason) => {
    sendSourceReport(sessionToken, source, reason).catch(() => {
      // подсказка серверу; потеря запроса не мешает — решает серверное состояние
    });
  });

  // Запись на устройстве: идёт, пока интервью идёт; по концу досылается, и только потом «спасибо»
  const tokenRef = useRef(sessionToken);
  tokenRef.current = sessionToken;
  const transport = useMemo(() => respondentTransport(() => tokenRef.current), []);
  const deviceSources = useMemo(() => wizardSteps(info.devices).map((step) => step.source), [info.devices]);
  const local = useLocalRecording({
    room,
    sources: deviceSources,
    recording: state?.status === "running",
    finished,
    scope: `respondent:${linkToken}`,
    transport,
    enabled: !superseded && !sessionInvalid,
  });

  const [pending, setPending] = useState<Partial<Record<Source, boolean>>>({});
  const [failures, setFailures] = useState<Partial<Record<Source, EnableFailure>>>({});
  const [tried, setTried] = useState<Partial<Record<Source, boolean>>>({});

  const enable = useCallback(
    (source: Source) => {
      if (!room || room.state !== ConnectionState.Connected) return;
      setPending((p) => ({ ...p, [source]: true }));
      setFailures((f) => ({ ...f, [source]: undefined }));
      setTried((p) => ({ ...p, [source]: true }));
      enableSource(room.localParticipant, source)
        .catch((error: unknown) => {
          const name = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
          console.warn(`Не удалось включить источник ${source}: ${name}`);
          setFailures((f) => ({ ...f, [source]: classifyEnableError(error) }));
        })
        .finally(() => setPending((p) => ({ ...p, [source]: false })));
    },
    [room],
  );

  const title = info.interview_title;
  if (superseded) {
    return (
      <RespondentShell title={title}>
        <MessageScreen
          icon={Link2Off}
          title={t("superseded.title")}
          description={t("superseded.description")}
        />
      </RespondentShell>
    );
  }
  if (finished && !local.uploaded) {
    const { uploadedBytes, pendingBytes, blocked } = local.progress;
    return (
      <RespondentShell title={title}>
        <MessageScreen
          icon={UploadCloud}
          title={t("uploading.title")}
          description={t("uploading.description")}
        >
          <p role="status" className="text-sm tabular-nums text-muted-foreground">
            {t("uploading.progress", {
              done: formatBytes(uploadedBytes),
              total: formatBytes(uploadedBytes + pendingBytes),
            })}
          </p>
          {blocked ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription className="flex flex-col items-start gap-3">
                {t("uploading.blocked")}
                <Button variant="outline" size="sm" onClick={local.retry}>
                  {t("uploading.retry")}
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
        </MessageScreen>
      </RespondentShell>
    );
  }
  if (finished) {
    return (
      <RespondentShell title={title}>
        <MessageScreen
          icon={CircleCheck}
          tone="success"
          title={t("thanks.title")}
          description={t("thanks.description")}
        />
      </RespondentShell>
    );
  }
  if (!state) {
    return (
      <RespondentShell title={title}>
        <div aria-busy="true" className="flex flex-col gap-3">
          <p className="sr-only">{t("loading")}</p>
          <Skeleton className="h-40 w-full" />
        </div>
      </RespondentShell>
    );
  }

  const view = selectRespondentView(state.status, state.sources);
  const steps = wizardSteps(info.devices);
  const sourceList = steps.map((step) => step.source);
  const sourceOf = (source: Source) => sourceStateOf(state.sources, source);
  const reconnecting = connectionState === ConnectionState.Reconnecting;

  const preview = room ? <CallStage /> : null;
  const audio = room ? <InterviewerAudio /> : null;

  const body = (() => {
    switch (view) {
      case "waiting_researcher":
        return (
          <RespondentShell title={title} step="check">
            <MessageScreen
              icon={Hourglass}
              title={t("waitingResearcher.title")}
              description={t("waitingResearcher.description")}
            />
          </RespondentShell>
        );
      case "wizard":
        return (
          <RespondentShell title={title} step="check">
            <header className="flex flex-col gap-1">
              <h1 className="text-xl font-semibold">{t("wizard.title")}</h1>
              <p className="text-sm text-muted-foreground">{t("wizard.description")}</p>
            </header>
            {!connected && !reconnecting ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t("wizard.connecting")}
              </p>
            ) : null}
            {room ? <InterviewerVideo hideWhenAbsent className="max-w-sm self-center" /> : null}
            <CheckSteps
              steps={steps}
              sourceOf={sourceOf}
              pending={pending}
              failures={failures}
              tried={tried}
              disabled={!connected}
              onEnable={enable}
            />
          </RespondentShell>
        );
      case "ready":
        return (
          <RespondentShell title={title} step="ready" wide>
            <ReadyCard sources={sourceList} sourceOf={sourceOf} preview={preview} audio={audio} />
          </RespondentShell>
        );
      case "running":
        return (
          <RespondentShell title={title} step="ready" done wide>
            <RunningCard sources={sourceList} sourceOf={sourceOf} preview={preview} audio={audio} />
          </RespondentShell>
        );
      case "paused":
        return (
          <RespondentShell title={title} step="ready" done>
            <PausePanel
              sources={state.sources}
              lostFromPause={state.pause?.lost ?? []}
              connected={connected}
              pending={pending}
              failures={failures}
              onEnable={enable}
              audio={audio}
            />
          </RespondentShell>
        );
      default:
        return null;
    }
  })();

  const content = (
    <>
      {reconnecting ? (
        <Alert role="status" data-testid="reconnecting">
          <AlertDescription>{t("reconnecting")}</AlertDescription>
        </Alert>
      ) : null}
      {body}
    </>
  );
  return room ? <RoomContext.Provider value={room}>{content}</RoomContext.Provider> : content;
}
