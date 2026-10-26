"use client";

import { ConnectionQuality, type Room, RoomEvent } from "livekit-client";
import { useEffect, useMemo, useRef, useState } from "react";
import { type ChunkStore, openChunkStore } from "./chunk-store";
import { type ClockSample, measureClock } from "./clock-sync";
import { RecordingManager } from "./recording-manager";
import { sourceIsLive, sourceStream } from "./source-streams";
import { readServerClockMs } from "./transports";
import type { UploadProgress, UploadTransport } from "./uploader";

const CLOCK_REFRESH_MS = 60_000;
const IDLE: UploadProgress = { recordings: 0, pendingBytes: 0, uploadedBytes: 0, blocked: false };
/** Сколько ждём закрытия менеджера предыдущей страницы, прежде чем докачивать оставшееся без него. */
const HANDOFF_WAIT_MS = 5000;

/**
 * Закрытие менеджера, оставшегося от предыдущей страницы этой вкладки (комната → результаты того же интервью).
 * Пока он не закончил, его журналы заняты; следующий менеджер ждёт, чтобы подхватить их, а не пропустить как чужие.
 */
let previousClosed: Promise<void> = Promise.resolve();

export interface UseLocalRecordingOptions {
  room: Room | null;
  /** Источники, которые нужны от этого устройства. */
  sources: string[];
  /** Интервью идёт: пишем. Пауза и конец останавливают запись. */
  recording: boolean;
  /** Интервью закончено: досылаем всё на полной скорости. */
  finished: boolean;
  /** Чья запись (для докачки после закрытой вкладки). */
  scope: string;
  transport: UploadTransport;
  enabled?: boolean;
}

export interface LocalRecordingState {
  progress: UploadProgress;
  /** Записи ещё есть что отправлять или идёт запись. */
  busy: boolean;
  /** Всё записанное принято сервером. */
  uploaded: boolean;
  retry: () => void;
}

/** Качество канала, при котором во время интервью не мешаем передаче в комнату загрузкой кусков. */
function channelIsGood(room: Room | null): boolean {
  const quality = room?.localParticipant.connectionQuality;
  return quality !== ConnectionQuality.Poor && quality !== ConnectionQuality.Lost;
}

/**
 * Запись на устройстве: пока интервью идёт, пишем камеру/микрофон/экран кусками и отправляем,
 * когда канал свободен; после конца досылаем остальное. Серверная запись остаётся основной.
 */
export function useLocalRecording({
  room,
  sources,
  recording,
  finished,
  scope,
  transport,
  enabled = true,
}: UseLocalRecordingOptions): LocalRecordingState {
  const [progress, setProgress] = useState<UploadProgress>(IDLE);
  const [manager, setManager] = useState<RecordingManager | null>(null);
  const [version, setVersion] = useState(0);
  const [recorders, setRecorders] = useState(0);
  const clockRef = useRef<ClockSample | null>(null);
  const roomRef = useRef(room);
  roomRef.current = room;
  const sourcesKey = sources.join(",");
  const wanted = useMemo(() => (sourcesKey ? sourcesKey.split(",") : []), [sourcesKey]);

  // Хранилище, менеджер и докачка оставшегося от прошлой вкладки
  useEffect(() => {
    if (!enabled || !RecordingManager.canRecord()) return;
    let disposed = false;
    let created: RecordingManager | null = null;
    void openChunkStore().then(async (store: ChunkStore) => {
      if (disposed) return;
      created = new RecordingManager({
        store,
        transport,
        scope,
        clock: () => clockRef.current,
        canUploadLive: () => channelIsGood(roomRef.current),
        onProgress: setProgress,
        onError: (error) => console.warn("Запись на устройстве: ошибка", error),
      });
      await Promise.race([previousClosed, new Promise((resolve) => setTimeout(resolve, HANDOFF_WAIT_MS))]);
      if ((await created.resumeLeftovers()) > 0) created.flush();
      if (!disposed) setManager(created);
    });
    return () => {
      disposed = true;
      // Уход со страницы: дописываем и закрываем записи на устройстве; отправка продолжится при следующем открытии
      const closing = created;
      if (closing) previousClosed = closing.stopAll().then(() => closing.dispose());
      setManager(null);
    };
  }, [enabled, scope, transport]);

  // Сдвиг часов: измеряем при старте и обновляем, пока идёт запись
  useEffect(() => {
    if (!manager) return;
    let cancelled = false;
    const measure = async () => {
      const sample = await measureClock(readServerClockMs);
      if (!cancelled && sample) clockRef.current = sample;
    };
    void measure();
    const timer = setInterval(() => void measure(), CLOCK_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [manager]);

  // Изменения в комнате, после которых можно (или нужно) перезапустить запись источника
  useEffect(() => {
    if (!room) return;
    const bump = () => setVersion((n) => n + 1);
    const events = [
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
    ] as const;
    for (const event of events) room.on(event, bump);
    return () => {
      for (const event of events) room.off(event, bump);
    };
  }, [room]);

  // Запуск и остановка записи по состоянию интервью
  // biome-ignore lint/correctness/useExhaustiveDependencies: version перезапускает проверку дорожек
  useEffect(() => {
    if (!manager) return;
    if (!recording || !room) {
      void manager.stopAll().then(() => setRecorders(0));
      return;
    }
    let cancelled = false;
    void (async () => {
      for (const source of wanted) {
        if (cancelled) continue;
        if (manager.isRecording(source)) {
          // Выключен или пропал: останавливаем сегмент; при включении начнётся новый (LOCAL_RECORDING.md §5).
          // В файле камеры есть клон микрофона: выключили микрофон — сегмент камеры переначинаем без звука
          const micOff =
            source === "camera" && manager.hasSyncAudio(source) && !sourceIsLive(room, "microphone");
          if (sourceIsLive(room, source) && !micOff) continue;
          await manager.stop(source);
          if (cancelled || !sourceIsLive(room, source)) continue;
        }
        const stream = sourceStream(room, source);
        if (stream) await manager.start(stream);
      }
      if (!cancelled) setRecorders(wanted.filter((s) => manager.isRecording(s)).length);
    })();
    return () => {
      cancelled = true;
    };
  }, [manager, recording, room, wanted, version]);

  // Интервью закончено: сброс на полной скорости
  useEffect(() => {
    if (manager && finished) {
      void manager.stopAll().then(() => manager.flush());
    }
  }, [manager, finished]);

  const busy = recorders > 0 || progress.pendingBytes > 0 || progress.recordings > 0;

  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  const supported = enabled && RecordingManager.canRecord();
  const uploaded =
    !supported || (finished && manager !== null && progress.recordings === 0 && recorders === 0);

  return { progress, busy, uploaded, retry: () => manager?.retry() };
}
