/**
 * Сдвиг часов устройства относительно сервера (в духе NTP/Cristian): шлём запрос, берём середину
 * между отправкой и получением, из нескольких попыток выбираем обмен с наименьшей задержкой.
 * Ошибка оценки не больше половины этой задержки (RECORDING_AND_SYNC.md).
 */
export interface ClockSample {
  /** Сколько прибавить ко времени устройства, чтобы получить время сервера. */
  offsetMs: number;
  /** Круговая задержка обмена, давшего оценку. */
  rttMs: number;
}

/** Время устройства в мс (Unix) с долями: часы монотонные, поэтому не прыгают от ручной подстройки времени. */
export function deviceNowMs(): number {
  return performance.timeOrigin + performance.now();
}

export async function measureClock(
  readServerMs: () => Promise<number>,
  options: { samples?: number; now?: () => number } = {},
): Promise<ClockSample | null> {
  const samples = options.samples ?? 8;
  const now = options.now ?? deviceNowMs;
  let best: ClockSample | null = null;
  for (let i = 0; i < samples; i++) {
    const sent = now();
    let server: number;
    try {
      server = await readServerMs();
    } catch {
      continue;
    }
    const received = now();
    const rttMs = received - sent;
    if (rttMs < 0 || !Number.isFinite(server)) continue;
    if (best === null || rttMs < best.rttMs) {
      best = { offsetMs: server - (sent + received) / 2, rttMs };
    }
  }
  return best;
}
