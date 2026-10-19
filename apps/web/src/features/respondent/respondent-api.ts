import {
  respondentCreateSession,
  respondentLinkInfo,
  respondentRoomToken,
  respondentSourceReport,
  respondentState,
} from "@/api/generated/sdk.gen";
import type { Device, LossReason, Source } from "@/api/generated/types.gen";

/**
 * Запросы респондента: Bearer-токен сессии, без cookie исследователя и без CSRF
 * (ACCESS.md). Токен сессии не логируется.
 */
function bearer(token: string) {
  return { headers: { Authorization: `Bearer ${token}` }, credentials: "omit" as const };
}

const anonymous = { credentials: "omit" as const };

export const linkInfoQueryKey = (linkToken: string) => ["respondent", "link", linkToken] as const;
export const stateQueryKey = (sessionToken: string) => ["respondent", "state", sessionToken] as const;
export const roomTokenQueryKey = (sessionToken: string) =>
  ["respondent", "room-token", sessionToken] as const;

export async function fetchLinkInfo(linkToken: string) {
  return (await respondentLinkInfo({ path: { token: linkToken }, ...anonymous, throwOnError: true })).data;
}

export async function createSession(linkToken: string, device: Device, consentVersion: string) {
  return (
    await respondentCreateSession({
      path: { token: linkToken },
      body: { device, consent: true, consent_version: consentVersion },
      ...anonymous,
      throwOnError: true,
    })
  ).data;
}

export async function fetchState(sessionToken: string) {
  return (await respondentState({ ...bearer(sessionToken), throwOnError: true })).data;
}

export async function fetchRoomToken(sessionToken: string) {
  return (await respondentRoomToken({ ...bearer(sessionToken), throwOnError: true })).data;
}

export async function sendSourceReport(sessionToken: string, source: Source, reason: LossReason) {
  await respondentSourceReport({ ...bearer(sessionToken), body: { source, reason }, throwOnError: true });
}
