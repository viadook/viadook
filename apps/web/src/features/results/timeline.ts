import type { ResultFileOut } from "@/api/generated/types.gen";

/** Порог расхождения `currentTime` элемента и ведущих часов, после которого его перематывают. */
export const DRIFT_THRESHOLD_MS = 150;

/** Сегмент записи на общей шкале интервью (всё в миллисекундах от начала интервью). */
export type TimelineSegment = {
  fileId: string;
  segmentNo: number;
  /** Смещение начала сегмента от начала интервью. */
  offsetMs: number;
  durationMs: number;
};

/** Дорожка: все сегменты одного источника одного устройства, склеенные по порядку, с разрывами между ними. */
export type Track = {
  key: string;
  role: string;
  device: string;
  source: ResultFileOut["source"];
  kind: ResultFileOut["kind"];
  segments: TimelineSegment[];
};

export type Gap = { fromMs: number; toMs: number };

export function trackKey(file: Pick<ResultFileOut, "role" | "device" | "source">): string {
  return `${file.role}|${file.device}|${file.source}`;
}

/** Смещение момента `iso` от начала интервью `originIso`, мс. */
export function offsetMs(iso: string, originIso: string): number {
  return new Date(iso).getTime() - new Date(originIso).getTime();
}

/** Файл можно положить на шкалу: он доступен и у него известны начало и длительность. */
export function isPlayable(file: ResultFileOut): boolean {
  return file.available && file.started_at !== null && (file.duration_ms ?? 0) > 0;
}

/**
 * Склеивает доступные файлы одного источника в дорожки; сегменты упорядочены по смещению.
 * На шкалу идут только основные файлы: запись с устройства и серверная копия того же времени не дублируются.
 */
export function buildTracks(files: ResultFileOut[], originIso: string): Track[] {
  const byKey = new Map<string, Track>();
  for (const file of files) {
    if (!file.primary || !isPlayable(file) || file.started_at === null) continue;
    const key = trackKey(file);
    let track = byKey.get(key);
    if (!track) {
      track = {
        key,
        role: file.role,
        device: file.device,
        source: file.source,
        kind: file.kind,
        segments: [],
      };
      byKey.set(key, track);
    }
    track.segments.push({
      fileId: file.id,
      segmentNo: file.segment_no,
      offsetMs: Math.max(0, offsetMs(file.started_at, originIso)),
      durationMs: file.duration_ms ?? 0,
    });
  }
  const tracks = [...byKey.values()];
  for (const track of tracks) track.segments.sort((a, b) => a.offsetMs - b.offsetMs);
  return tracks;
}

export function segmentEnd(segment: TimelineSegment): number {
  return segment.offsetMs + segment.durationMs;
}

/** Сегмент, который идёт в момент `t`; конец сегмента не включается. В разрыве — `null`. */
export function activeSegment(track: Track, t: number): TimelineSegment | null {
  return track.segments.find((s) => t >= s.offsetMs && t < segmentEnd(s)) ?? null;
}

/** Время внутри файла сегмента для момента `t` шкалы, мс (не выходит за пределы файла). */
export function localTimeMs(segment: TimelineSegment, t: number): number {
  return Math.min(Math.max(t - segment.offsetMs, 0), segment.durationMs);
}

/** Нужно ли перемотать элемент: его позиция расходится с ожидаемой больше порога. */
export function needsDriftCorrection(
  actualMs: number,
  expectedMs: number,
  thresholdMs: number = DRIFT_THRESHOLD_MS,
): boolean {
  return Math.abs(actualMs - expectedMs) > thresholdMs;
}

/** Промежутки без записи внутри `[0, totalMs]`: до первого сегмента, между сегментами и после последнего. */
export function trackGaps(track: Track, totalMs: number): Gap[] {
  const gaps: Gap[] = [];
  let cursor = 0;
  for (const s of track.segments) {
    if (s.offsetMs > cursor) gaps.push({ fromMs: cursor, toMs: Math.min(s.offsetMs, totalMs) });
    cursor = Math.max(cursor, segmentEnd(s));
  }
  if (cursor < totalMs) gaps.push({ fromMs: cursor, toMs: totalMs });
  return gaps.filter((g) => g.toMs > g.fromMs);
}

/** Длина общей шкалы: интервью целиком, а если конца нет — до конца самого позднего сегмента или метки. */
export function timelineDuration(
  startedAt: string | null,
  endedAt: string | null,
  tracks: Track[],
  extraEndsMs: number[] = [],
): number {
  if (startedAt && endedAt) return Math.max(0, offsetMs(endedAt, startedAt));
  const ends = [...tracks.flatMap((t) => t.segments.map(segmentEnd)), ...extraEndsMs];
  return ends.length > 0 ? Math.max(...ends) : 0;
}

export function clamp(valueMs: number, totalMs: number): number {
  return Math.min(Math.max(valueMs, 0), totalMs);
}

/** Ведущие часы: позиция в момент старта плюс прошедшее реальное время с учётом скорости. */
export function clockTime(baseMs: number, elapsedWallMs: number, rate: number, totalMs: number): number {
  return clamp(baseMs + elapsedWallMs * rate, totalMs);
}

/** «мм:сс»; от часа — «ч:мм:сс». */
export function formatClock(ms: number): string {
  const totalSeconds = Math.floor(Math.max(ms, 0) / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Размер в человекочитаемом виде (десятичные единицы, как в проводнике). */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} Б`;
  const units = ["КБ", "МБ", "ГБ", "ТБ"];
  let value = bytes / 1000;
  let i = 0;
  while (value >= 1000 && i < units.length - 1) {
    value /= 1000;
    i += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, "")} ${units[i]}`;
}

/** Доля шкалы 0..100 для подстановки в `left`/`width`. */
export function percent(ms: number, totalMs: number): number {
  return totalMs > 0 ? (clamp(ms, totalMs) / totalMs) * 100 : 0;
}
