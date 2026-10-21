import {
  healthClock,
  recordingsInterviewerCompleteRecording,
  recordingsInterviewerListRecordings,
  recordingsInterviewerStartRecording,
  recordingsRespondentCompleteRecording,
  recordingsRespondentListRecordings,
  recordingsRespondentStartRecording,
} from "@/api/generated/sdk.gen";
import { apiFetch } from "@/lib/api";
import type { UploadTransport } from "./uploader";

const CHUNK_TIMEOUT_MS = 120_000;

async function putChunk(url: string, init: RequestInit, data: Blob, sha256: string): Promise<void> {
  await apiFetch(url, {
    ...init,
    method: "PUT",
    headers: {
      ...(init.headers as Record<string, string>),
      "Content-Type": "application/octet-stream",
      "X-Content-SHA256": sha256,
    },
    body: data,
    signal: AbortSignal.timeout(CHUNK_TIMEOUT_MS),
  });
}

/** Респондент: Bearer-токен сессии, без cookie (как остальные запросы респондента). */
export function respondentTransport(getToken: () => string): UploadTransport {
  const auth = () => ({ headers: { Authorization: `Bearer ${getToken()}` }, credentials: "omit" as const });
  return {
    async start(body) {
      return (await recordingsRespondentStartRecording({ ...auth(), body, throwOnError: true })).data;
    },
    async putChunk(recordingId, index, data, sha256) {
      await putChunk(`/api/v1/respondent/recordings/${recordingId}/chunks/${index}`, auth(), data, sha256);
    },
    async complete(recordingId, body) {
      await recordingsRespondentCompleteRecording({
        ...auth(),
        path: { recording_id: recordingId },
        body,
        throwOnError: true,
      });
    },
    async list() {
      return (await recordingsRespondentListRecordings({ ...auth(), throwOnError: true })).data;
    },
  };
}

/** Интервьюер: cookie сессии и CSRF-заголовок (его добавляет apiFetch). */
export function interviewerTransport(interviewId: string): UploadTransport {
  const path = { interview_id: interviewId };
  return {
    async start(body) {
      return (await recordingsInterviewerStartRecording({ path, body, throwOnError: true })).data;
    },
    async putChunk(recordingId, index, data, sha256) {
      await putChunk(
        `/api/v1/interviews/${interviewId}/recordings/${recordingId}/chunks/${index}`,
        { credentials: "include" },
        data,
        sha256,
      );
    },
    async complete(recordingId, body) {
      await recordingsInterviewerCompleteRecording({
        path: { ...path, recording_id: recordingId },
        body,
        throwOnError: true,
      });
    },
    async list() {
      return (await recordingsInterviewerListRecordings({ path, throwOnError: true })).data;
    },
  };
}

/** Серверное время для оценки сдвига часов; без авторизации и cookie. */
export async function readServerClockMs(): Promise<number> {
  const response = await healthClock({ credentials: "omit", cache: "no-store", throwOnError: true });
  return response.data.server_time_ms;
}
