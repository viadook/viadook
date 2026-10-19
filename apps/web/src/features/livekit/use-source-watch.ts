"use client";

import {
  ConnectionState,
  type LocalTrackPublication,
  type Participant,
  type Room,
  RoomEvent,
  Track,
  TrackEvent,
  type TrackPublication,
} from "livekit-client";
import { useEffect, useRef } from "react";
import type { LossReason, Source } from "@/api/generated/types.gen";
import { toInterviewSource } from "./sources";

export type SourceReportHandler = (source: Source, reason: LossReason) => void;

/** Не отправлять повторную подсказку по тому же источнику чаще, чем раз в это время. */
const DEDUPE_MS = 1500;

/**
 * Следит за собственными источниками респондента и сообщает о потере:
 * остановка показа/снятие трека → `user_stopped`, mute → `muted`, обрыв устройства → `device_error`.
 * Это только подсказка серверу — интерфейс опирается на серверное состояние.
 */
export function useSourceWatch(room: Room | null, onReport: SourceReportHandler): void {
  const reportRef = useRef(onReport);
  reportRef.current = onReport;

  useEffect(() => {
    if (!room) return;
    const lastSent = new Map<Source, number>();
    const report = (source: Source | null, reason: LossReason) => {
      if (!source) return;
      const now = Date.now();
      if (now - (lastSent.get(source) ?? 0) < DEDUPE_MS) return;
      lastSent.set(source, now);
      reportRef.current(source, reason);
    };

    const watchedTracks = new Set<object>();
    const watchEnded = (publication: LocalTrackPublication) => {
      const track = publication.track;
      if (!track || watchedTracks.has(track)) return;
      watchedTracks.add(track);
      const source = toInterviewSource(publication.source);
      track.on(TrackEvent.Ended, () => {
        // Показ экрана снимается самим SDK и приходит как LocalTrackUnpublished; здесь — обрыв устройства.
        if (publication.source !== Track.Source.ScreenShare) report(source, "device_error");
      });
    };

    const onUnpublished = (publication: LocalTrackPublication) => {
      if (room.state !== ConnectionState.Connected) return;
      report(toInterviewSource(publication.source), "user_stopped");
    };
    const onMuted = (publication: TrackPublication, participant: Participant) => {
      if (!participant.isLocal) return;
      report(toInterviewSource(publication.source), "muted");
    };

    room.on(RoomEvent.LocalTrackPublished, watchEnded);
    room.on(RoomEvent.LocalTrackUnpublished, onUnpublished);
    room.on(RoomEvent.TrackMuted, onMuted);
    for (const publication of room.localParticipant.trackPublications.values()) {
      watchEnded(publication as LocalTrackPublication);
    }
    return () => {
      room.off(RoomEvent.LocalTrackPublished, watchEnded);
      room.off(RoomEvent.LocalTrackUnpublished, onUnpublished);
      room.off(RoomEvent.TrackMuted, onMuted);
    };
  }, [room]);
}
