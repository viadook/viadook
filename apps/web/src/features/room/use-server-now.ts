import { useEffect, useRef, useState } from "react";
import { serverNowMs } from "./timeline";

const TICK_MS = 500;

/**
 * Серверное «сейчас» в миллисекундах: время сервера из последнего ответа состояния плюс то, сколько
 * прошло по часам браузера. Так таймеры не зависят от того, как настроены часы у ведущего.
 */
export function useServerNow(serverTime: string): number {
  const [now, setNow] = useState(() => Date.now());
  const received = useRef({ serverTime, at: now });
  if (received.current.serverTime !== serverTime) received.current = { serverTime, at: Date.now() };

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(id);
  }, []);

  return serverNowMs(received.current.serverTime, received.current.at, now);
}
