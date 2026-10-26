"use client";

import { ConnectionState, DisconnectReason, Room, RoomEvent } from "livekit-client";
import { useEffect, useRef, useState } from "react";

export interface RoomCredentials {
  url: string;
  token: string;
}

export interface UseLivekitRoomOptions {
  /** Адрес и токен из API; `null` — не подключаться (и отключиться, если были подключены). */
  credentials: RoomCredentials | null | undefined;
  /** Токен не подошёл или сервер недоступен: вызывающий может запросить новый токен. */
  onConnectFailed?: () => void;
}

export interface LivekitRoomState {
  room: Room | null;
  connectionState: ConnectionState;
}

/** Через сколько повторять подключение после обрыва или неудачной попытки. */
const RETRY_DELAY_MS = 2000;

/**
 * Одно подключение к комнате LiveKit: создаёт Room при появлении данных, отключает при размонтировании
 * или смене токена; после обрыва, который SDK не смог починить, подключается заново. Токены не логируются.
 */
export function useLivekitRoom({ credentials, onConnectFailed }: UseLivekitRoomOptions): LivekitRoomState {
  const [state, setState] = useState<LivekitRoomState>({
    room: null,
    connectionState: ConnectionState.Disconnected,
  });
  const [attempt, setAttempt] = useState(0);
  const failedRef = useRef(onConnectFailed);
  failedRef.current = onConnectFailed;

  const url = credentials?.url;
  const token = credentials?.token;

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt лишь перезапускает подключение
  useEffect(() => {
    if (!url || !token) return;
    const room = new Room();
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      if (!disposed) setState({ room, connectionState: room.state });
    };
    const retryLater = () => {
      if (disposed || retryTimer) return;
      retryTimer = setTimeout(() => setAttempt((n) => n + 1), RETRY_DELAY_MS);
    };
    room.on(RoomEvent.ConnectionStateChanged, sync);
    room.on(RoomEvent.Disconnected, (reason) => {
      sync();
      if (reason !== DisconnectReason.CLIENT_INITIATED) retryLater();
    });
    sync();
    room.connect(url, token).catch(() => {
      if (disposed) return;
      failedRef.current?.();
      retryLater();
    });
    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      room.removeAllListeners();
      void room.disconnect();
      // Отключённая комната не должна остаться в состоянии: потребители увидели бы её со старым connectionState.
      // При перезапуске подключения следующий запуск эффекта тут же запишет новую комнату.
      setState({ room: null, connectionState: ConnectionState.Disconnected });
    };
  }, [url, token, attempt]);

  return state;
}
