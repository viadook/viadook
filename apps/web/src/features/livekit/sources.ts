import { type LocalParticipant, Track } from "livekit-client";
import type { Source } from "@/api/generated/types.gen";
import {
  CAMERA_CAPTURE,
  CAMERA_PUBLISH,
  MICROPHONE_CAPTURE,
  MICROPHONE_PUBLISH,
  SCREEN_CAPTURE,
  SCREEN_PUBLISH,
} from "./publish-options";

/** Источник LiveKit → источник интервью (то, что знает API). */
export function toInterviewSource(source: Track.Source): Source | null {
  switch (source) {
    case Track.Source.Camera:
      return "camera";
    case Track.Source.Microphone:
      return "microphone";
    case Track.Source.ScreenShare:
      return "screen";
    default:
      return null;
  }
}

/** Включает (публикует или снимает с mute) один источник респондента с параметрами ADR 0010. */
export async function enableSource(participant: LocalParticipant, source: Source): Promise<void> {
  switch (source) {
    case "camera":
      await participant.setCameraEnabled(true, CAMERA_CAPTURE, CAMERA_PUBLISH);
      return;
    case "microphone":
      await participant.setMicrophoneEnabled(true, MICROPHONE_CAPTURE, MICROPHONE_PUBLISH);
      return;
    case "screen":
      await participant.setScreenShareEnabled(true, SCREEN_CAPTURE, SCREEN_PUBLISH);
      return;
  }
}

export type EnableFailure = "denied" | "not_found" | "unknown";

/** Причина неудачи включения по имени DOMException из getUserMedia/getDisplayMedia. */
export function classifyEnableError(error: unknown): EnableFailure {
  const name =
    typeof (error as { name?: unknown } | null)?.name === "string" ? (error as { name: string }).name : "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "AbortError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "NotReadableError") {
    return "not_found";
  }
  return "unknown";
}
