"use client";

import { RoomEvent, Track, type Participant, type Room, type TrackPublication } from "livekit-client";
import { useEffect } from "react";
import { reportMicrophoneState } from "@/features/room/room-api";

function participantRole(participant: Participant): "interviewer" | "respondent" | null {
  if (participant.identity.startsWith("i-")) return "interviewer";
  if (participant.identity.startsWith("r-")) return "respondent";
  return null;
}

/** Фиксирует mute/unmute микрофона обоих участников по событиям LiveKit. */
export function useMicrophoneStateWatch(room: Room | null, interviewId: string): void {
  useEffect(() => {
    if (!room) return;
    const reported = new Map<string, boolean>();
    const latest = new Map<string, boolean>();
    const sending = new Set<string>();

    const send = (role: "interviewer" | "respondent") => {
      if (sending.has(role)) return;
      const muted = latest.get(role);
      if (muted === undefined || reported.get(role) === muted) return;
      sending.add(role);
      let succeeded = false;
      void reportMicrophoneState(interviewId, role, muted)
        .then(() => {
          reported.set(role, muted);
          succeeded = true;
        })
        .catch(() => {
          // Событие аналитическое: временная ошибка отправки не должна мешать звонку.
        })
        .finally(() => {
          sending.delete(role);
          if (latest.get(role) !== reported.get(role) && (succeeded || latest.get(role) !== muted)) {
            send(role);
          }
        });
    };

    const report = (participant: Participant, publication: TrackPublication, muted = publication.isMuted) => {
      if (publication.source !== Track.Source.Microphone) return;
      const role = participantRole(participant);
      if (!role) return;
      latest.set(role, muted);
      send(role);
    };

    const onMuted = (publication: TrackPublication, participant: Participant) =>
      report(participant, publication, true);
    const onUnmuted = (publication: TrackPublication, participant: Participant) =>
      report(participant, publication, false);
    const onPublished = (publication: TrackPublication, participant: Participant) => report(participant, publication);

    const syncParticipant = (participant: Participant) => {
      for (const publication of participant.trackPublications.values()) report(participant, publication);
    };
    const syncRoom = () => {
      syncParticipant(room.localParticipant);
      for (const participant of room.remoteParticipants.values()) syncParticipant(participant);
    };

    room.on(RoomEvent.TrackMuted, onMuted);
    room.on(RoomEvent.TrackUnmuted, onUnmuted);
    room.on(RoomEvent.TrackPublished, onPublished);
    room.on(RoomEvent.LocalTrackPublished, onPublished);
    room.on(RoomEvent.ParticipantConnected, syncParticipant);
    room.on(RoomEvent.Reconnected, syncRoom);
    syncRoom();

    return () => {
      room.off(RoomEvent.TrackMuted, onMuted);
      room.off(RoomEvent.TrackUnmuted, onUnmuted);
      room.off(RoomEvent.TrackPublished, onPublished);
      room.off(RoomEvent.LocalTrackPublished, onPublished);
      room.off(RoomEvent.ParticipantConnected, syncParticipant);
      room.off(RoomEvent.Reconnected, syncRoom);
    };
  }, [room, interviewId]);
}
