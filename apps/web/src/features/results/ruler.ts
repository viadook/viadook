import { formatClock } from "./timeline";

export interface RulerTick {
  ms: number;
  /** Подпись у «крупного» штриха; у мелких — `null`. */
  label: string | null;
}

interface RulerStep {
  /** Для шкал до этой длины, мс. */
  upTo: number;
  minorMs: number;
  /** Подпись каждые столько мс — кратна `minorMs`. */
  labelEveryMs: number;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** Шаг штрихов зависит от длины интервью: короткие — подписи каждые 30 с, средние — каждую минуту, длинные — реже. */
const STEPS: RulerStep[] = [
  { upTo: 3 * MINUTE, minorMs: 5 * SECOND, labelEveryMs: 30 * SECOND },
  { upTo: 20 * MINUTE, minorMs: 30 * SECOND, labelEveryMs: MINUTE },
  { upTo: 60 * MINUTE, minorMs: MINUTE, labelEveryMs: 5 * MINUTE },
  { upTo: Number.POSITIVE_INFINITY, minorMs: 5 * MINUTE, labelEveryMs: 15 * MINUTE },
];

/** Штрихи линейки на шкале `[0, totalMs]`: мелкие без подписи, крупные с «мм:сс». Пустая шкала — без штрихов. */
export function rulerTicks(totalMs: number): RulerTick[] {
  if (!(totalMs > 0)) return [];
  const step = STEPS.find((candidate) => totalMs <= candidate.upTo) ?? STEPS[STEPS.length - 1];
  if (!step) return [];
  const ticks: RulerTick[] = [];
  for (let ms = 0; ms <= totalMs; ms += step.minorMs) {
    ticks.push({ ms, label: ms % step.labelEveryMs === 0 ? formatClock(ms) : null });
  }
  return ticks;
}
