"use client";

import { RoomContext } from "@livekit/components-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ConnectionState } from "livekit-client";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { RespondentLinkInfoOut, Source } from "@/api/generated/types.gen";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { lossReasonKey } from "@/features/livekit/reasons";
import { classifyEnableError, type EnableFailure, enableSource } from "@/features/livekit/sources";
import { useLivekitRoom } from "@/features/livekit/use-livekit-room";
import { useSourceWatch } from "@/features/livekit/use-source-watch";
import { ApiError } from "@/lib/api";
import { InterviewerAudio, LocalCameraPreview } from "./local-preview";
import {
  fetchRoomToken,
  fetchState,
  roomTokenQueryKey,
  sendSourceReport,
  stateQueryKey,
} from "./respondent-api";
import { MessageScreen } from "./screens";
import { SourceCard } from "./source-card";
import { selectRespondentView, sourceStateOf, sourcesToRestore, wizardSteps } from "./wizard";

const STATE_POLL_MS = 1000;
const ROOM_POLL_MS = 2000;

interface SessionViewProps {
  info: RespondentLinkInfoOut;
  sessionToken: string;
  /** Сессия недействительна (не «заменена»): вернуться к согласию. */
  onSessionLost: () => void;
}

/** Живая часть респондента: серверное состояние, комната LiveKit, мастер, пауза, конец. */
export function SessionView({ info, sessionToken, onSessionLost }: SessionViewProps) {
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

  if (superseded)
    return <MessageScreen title={t("superseded.title")} description={t("superseded.description")} />;
  if (finished) return <MessageScreen title={t("thanks.title")} description={t("thanks.description")} />;
  if (!state) return <p className="text-sm text-muted-foreground">{t("loading")}</p>;

  const view = selectRespondentView(state.status, state.sources);
  const steps = wizardSteps(info.devices);
  const reconnecting = connectionState === ConnectionState.Reconnecting;

  const preview = room ? <LocalCameraPreview /> : null;
  const audio = room ? <InterviewerAudio /> : null;

  const body = (() => {
    switch (view) {
      case "waiting_researcher":
        return (
          <MessageScreen
            title={t("waitingResearcher.title")}
            description={t("waitingResearcher.description")}
          />
        );
      case "wizard":
      case "ready":
        return (
          <div className="flex flex-col gap-4">
            {view === "ready" ? (
              <MessageScreen title={t("wizard.ready.title")} description={t("wizard.ready.description")}>
                {preview}
                {audio}
              </MessageScreen>
            ) : (
              <header className="flex flex-col gap-1">
                <h1 className="text-xl font-semibold">{t("wizard.title")}</h1>
                <p className="text-sm text-muted-foreground">{t("wizard.description")}</p>
              </header>
            )}
            {!connected && !reconnecting ? (
              <p className="text-sm text-muted-foreground">{t("wizard.connecting")}</p>
            ) : null}
            {steps.map((step) => (
              <SourceCard
                key={step.source}
                number={step.number}
                source={step.source}
                server={sourceStateOf(state.sources, step.source)}
                pending={Boolean(pending[step.source])}
                failure={failures[step.source]}
                published={Boolean(tried[step.source])}
                disabled={!connected}
                onEnable={() => enable(step.source)}
              />
            ))}
          </div>
        );
      case "running":
        return (
          <MessageScreen title={t("running.title")} description={t("running.description")}>
            {preview}
            {audio}
          </MessageScreen>
        );
      case "paused": {
        const lost = sourcesToRestore(state.sources);
        return (
          <div className="flex flex-col gap-4">
            <Alert
              role="alert"
              className="border-2 border-status-paused bg-status-paused/10 text-foreground"
              data-testid="pause-banner"
            >
              <AlertDescription className="flex flex-col gap-3 text-foreground">
                <h1 className="text-2xl font-semibold">{t("paused.title")}</h1>
                <p>{t("paused.description")}</p>
                <ul className="flex flex-col gap-3">
                  {lost.map((item) => {
                    const reason = lossReasonKey(
                      item.reason ?? state.pause?.lost.find((l) => l.source === item.source)?.reason,
                    );
                    const failure = failures[item.source];
                    return (
                      <li key={item.source} className="flex flex-wrap items-center justify-between gap-3">
                        <span className="text-base font-medium">
                          {t(`sourceName.${item.source}`)}: {t(`reason.${reason}`, { source: item.source })}
                        </span>
                        <Button
                          onClick={() => enable(item.source)}
                          disabled={!connected || Boolean(pending[item.source])}
                          aria-label={`${t("paused.resume")}: ${t(`sourceName.${item.source}`)}`}
                        >
                          {t("paused.resume")}
                        </Button>
                        {failure ? (
                          <span role="alert" className="w-full text-sm text-destructive">
                            {t(`enableError.${failure}`)}
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </AlertDescription>
            </Alert>
            {preview}
            {audio}
          </div>
        );
      }
      default:
        return null;
    }
  })();

  const content = (
    <div className="flex flex-col gap-4">
      {reconnecting ? (
        <Alert role="status" data-testid="reconnecting">
          <AlertDescription>{t("reconnecting")}</AlertDescription>
        </Alert>
      ) : null}
      {body}
    </div>
  );
  return room ? <RoomContext.Provider value={room}>{content}</RoomContext.Provider> : content;
}
