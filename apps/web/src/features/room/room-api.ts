import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { interviewsGetInterview, roomMediaState, roomRoomToken, roomState } from "@/api/generated/sdk.gen";
import type { InterviewerStateOut } from "@/api/generated/types.gen";
import { ApiError } from "@/lib/api";
import { mergeEvents } from "./timeline";

export const STATE_POLL_MS = 1000;

export const roomStateKey = (id: string) => ["room", id, "state"] as const;
export const roomInterviewKey = (id: string) => ["room", id, "interview"] as const;
export const roomTokenKey = (id: string) => ["room", id, "token"] as const;

export function useRoomInterview(id: string) {
  return useQuery({
    queryKey: roomInterviewKey(id),
    queryFn: async () =>
      (await interviewsGetInterview({ path: { interview_id: id }, throwOnError: true })).data,
  });
}

/**
 * Состояние комнаты раз в секунду. Сервер отдаёт события после `after`; мы копим их у себя
 * и каждый раз возвращаем полный список. Опрос останавливается после завершения интервью.
 */
export function useRoomState(id: string) {
  const eventsRef = useRef<InterviewerStateOut["events"]>([]);
  const afterRef = useRef(0);
  return useQuery({
    queryKey: roomStateKey(id),
    queryFn: async (): Promise<InterviewerStateOut> => {
      const data = (
        await roomState({
          path: { interview_id: id },
          query: { after: afterRef.current },
          throwOnError: true,
        })
      ).data;
      eventsRef.current = mergeEvents(eventsRef.current, data.events);
      const maxSeq = eventsRef.current.at(-1)?.seq ?? 0;
      afterRef.current = Math.max(afterRef.current, maxSeq);
      return { ...data, events: eventsRef.current };
    },
    refetchInterval: (query) => (query.state.data?.status === "finished" ? false : STATE_POLL_MS),
    refetchIntervalInBackground: true,
    retry: (count, error) =>
      !(error instanceof ApiError && error.status < 500 && error.status !== 0) && count < 3,
  });
}

export function useRoomToken(id: string, enabled: boolean) {
  return useQuery({
    queryKey: roomTokenKey(id),
    queryFn: async () => (await roomRoomToken({ path: { interview_id: id }, throwOnError: true })).data,
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/** Сбросить состояние и токен после действия (открыть, начать, завершить, метка). */
export function useRefreshRoom(id: string) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: roomStateKey(id) });
    void queryClient.invalidateQueries({ queryKey: roomInterviewKey(id) });
  };
}


/** Передаёт состояние микрофона LiveKit в журнал событий интервью. */
export async function reportMicrophoneState(
  interviewId: string,
  participant: "interviewer" | "respondent",
  muted: boolean,
) {
  await roomMediaState({
    path: { interview_id: interviewId },
    body: { participant, muted },
    throwOnError: true,
  });
}
