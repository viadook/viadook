import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  analysisArchiveAnalysis,
  analysisGetAnalysis,
  analysisGetAnalysisReport,
  analysisGetAnalysisTranscript,
  analysisStartAnalysis,
} from "@/api/generated/sdk.gen";
import type { AnalysisStartIn, AnalysisStatus } from "@/api/generated/types.gen";
import { ApiError } from "@/lib/api";

export const analysisKey = ["analysis"] as const;

export function isActive(status: AnalysisStatus) {
  return status === "queued" || status === "running";
}

export function useAnalysis(interviewId: string) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: [...analysisKey, interviewId],
    queryFn: async () =>
      (await analysisGetAnalysis({ path: { interview_id: interviewId }, throwOnError: true })).data,
  });
  const hasData = query.data !== undefined;
  useEffect(() => {
    if (!hasData || typeof EventSource === "undefined") return;
    const source = new EventSource(`/api/v1/interviews/${encodeURIComponent(interviewId)}/analysis/events`);
    source.addEventListener("changed", () => {
      void queryClient.invalidateQueries({ queryKey: [...analysisKey, interviewId], exact: true });
    });
    // Сервер присылает событие при каждом подключении: восстановит состояние и после разрыва сети.
    return () => source.close();
  }, [interviewId, hasData, queryClient]);
  return query;
}

/** Отчёт читается, когда есть завершённый запуск; id запуска в ключе — при новом запуске отчёт обновится. */
export function useAnalysisReport(interviewId: string, runId: string | null) {
  return useQuery({
    queryKey: [...analysisKey, interviewId, "report", runId],
    enabled: runId !== null,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () =>
      (await analysisGetAnalysisReport({ path: { interview_id: interviewId }, throwOnError: true })).data,
  });
}

export function useAnalysisTranscript(interviewId: string, runId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: [...analysisKey, interviewId, "transcript", runId],
    enabled: runId !== null && enabled,
    staleTime: Number.POSITIVE_INFINITY,
    // Расшифровки может не быть (модуль не работал) — это не ошибка, а пустой результат
    queryFn: async () => {
      try {
        return (
          await analysisGetAnalysisTranscript({ path: { interview_id: interviewId }, throwOnError: true })
        ).data;
      } catch (error) {
        if (error instanceof ApiError && error.code === "transcript_not_found") return null;
        throw error;
      }
    },
  });
}

export function useStartAnalysis(interviewId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: AnalysisStartIn) =>
      (await analysisStartAnalysis({ path: { interview_id: interviewId }, body, throwOnError: true })).data,
    onSuccess: (data) => queryClient.setQueryData([...analysisKey, interviewId], data),
  });
}

/** Скрыть запуск (только администратор); после него показывается предыдущий завершённый запуск или форма запуска. */
export function useArchiveAnalysis(interviewId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (runId: string) =>
      (
        await analysisArchiveAnalysis({
          path: { interview_id: interviewId, run_id: runId },
          throwOnError: true,
        })
      ).data,
    onSuccess: (data) => {
      queryClient.setQueryData([...analysisKey, interviewId], data);
      // Не ждём перечитывания: диалог закрывается сразу, отчёт сменится, когда данные придут
      void queryClient.invalidateQueries({ queryKey: [...analysisKey, interviewId] });
    },
  });
}
