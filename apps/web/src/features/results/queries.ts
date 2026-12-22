import { useQuery } from "@tanstack/react-query";
import { analysisGetVoiceSignals, resultsGetResults, roomListMarks } from "@/api/generated/sdk.gen";

export const resultsKey = ["results"] as const;

export function useResults(id: string) {
  return useQuery({
    queryKey: [...resultsKey, id],
    queryFn: async () => (await resultsGetResults({ path: { interview_id: id }, throwOnError: true })).data,
  });
}

export function useVoiceSignals(id: string, runId: string | null) {
  return useQuery({
    queryKey: [...resultsKey, id, "voice-signals", runId],
    enabled: runId !== null,
    queryFn: async () =>
      (await analysisGetVoiceSignals({ path: { interview_id: id }, throwOnError: true })).data,
  });
}

export function useInterviewMarks(id: string) {
  return useQuery({
    queryKey: [...resultsKey, id, "marks"],
    queryFn: async () => (await roomListMarks({ path: { interview_id: id }, throwOnError: true })).data,
  });
}

/** Адреса выдачи файлов: тот же origin, cookie сессии идёт сама (rewrite `/api` на API). */
export const resultUrls = {
  file: (interviewId: string, fileId: string, download = false) =>
    `/api/v1/interviews/${interviewId}/files/${fileId}${download ? "?download=true" : ""}`,
  archive: (interviewId: string) => `/api/v1/interviews/${interviewId}/archive.zip`,
  manifest: (interviewId: string) => `/api/v1/interviews/${interviewId}/manifest.json`,
  marksCsv: (interviewId: string) => `/api/v1/interviews/${interviewId}/marks.csv`,
};
