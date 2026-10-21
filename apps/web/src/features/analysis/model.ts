import type {
  ConversationStats,
  InsightReport,
  Moment,
  StageInsight,
  TranscriptHit,
  TranscriptSegment,
} from "@/api/generated/types.gen";

export type Level = NonNullable<StageInsight["level"]>;
export type ComponentKey = StageInsight["components"][number]["key"];

/** Порядок составляющих везде одинаковый: от того, чему доверяем больше. */
export const COMPONENT_KEYS: ComponentKey[] = ["hesitation", "words", "voice", "face", "screen"];

/** Этап, по которому есть оценка: сравнивать можно только такие. */
export function hasIndex(stage: StageInsight): stage is StageInsight & { index: number; level: Level } {
  return stage.index !== null && stage.level !== null && !stage.insufficient_data;
}

export type Trust = "high" | "medium" | "low";

/** Доверие к индексу словами; пороги интерфейсные, как и уровни — предварительные. */
export function trustLevel(confidence: number): Trust {
  if (confidence >= 0.7) return "high";
  if (confidence >= 0.4) return "medium";
  return "low";
}

/**
 * Что в основном дало индекс этапа: вклад составляющей = доверие × балл (как в сводке, §7.3).
 * Берём наибольший вклад и близкие к нему (не меньше половины), не больше двух.
 */
export function mainDrivers(stage: StageInsight): ComponentKey[] {
  const weighted = stage.components
    .filter((c) => c.score !== null && c.score > 0)
    .map((c) => ({ key: c.key, weight: c.trust * (c.score ?? 0) }))
    .sort((a, b) => b.weight - a.weight);
  const top = weighted[0];
  if (!top) return [];
  return weighted
    .filter((c) => c.weight >= top.weight / 2)
    .slice(0, 2)
    .map((c) => c.key);
}

/** Самый трудный этап интервью (по индексу), если оценка есть хотя бы у одного. */
export function hardestStage(stages: StageInsight[]): StageInsight | null {
  let best: StageInsight | null = null;
  for (const stage of stages) {
    if (!hasIndex(stage)) continue;
    if (best === null || (best.index ?? -1) < stage.index) best = stage;
  }
  return best;
}

/** Глубина этапа в дереве (для отступа): «Задача» — 0, «Задача / Шаг» — 1. */
export function stageDepth(stage: StageInsight): number {
  return Math.max(0, stage.path.length - 1);
}

export function stageTitle(stage: StageInsight): string {
  return stage.path.join(" / ");
}

/** Название этапа по id; нет такого — null. */
export function stageTitles(stages: StageInsight[]): Map<string, string> {
  return new Map(stages.map((stage) => [stage.stage_id, stageTitle(stage)]));
}

/** Моменты, отсортированные по значимости (по убыванию), нужной полярности. */
export function momentsByScore(report: InsightReport, polarity: Moment["polarity"] | "all"): Moment[] {
  return report.moments
    .filter((moment) => polarity === "all" || moment.polarity === polarity)
    .sort((a, b) => b.score - a.score || a.offset_ms - b.offset_ms);
}

/**
 * Ломаная для графика: значение 0–100 → y (сверху вниз). Разрывы (null, пауза) разрывают линию.
 * Возвращает команды path для линии и для заливки под ней.
 */
export function seriesPaths(
  values: Array<number | null>,
  width: number,
  height: number,
): { line: string; area: string } {
  const n = values.length;
  if (n === 0) return { line: "", area: "" };
  const x = (i: number) => (n === 1 ? 0 : (i / (n - 1)) * width);
  const y = (v: number) => height - (Math.min(100, Math.max(0, v)) / 100) * height;
  let line = "";
  let area = "";
  let start = -1;
  const flush = (end: number) => {
    if (start < 0) return;
    area += `L${x(end).toFixed(1)} ${height} Z`;
    start = -1;
  };
  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (v === null || v === undefined || !Number.isFinite(v)) {
      flush(i - 1);
      continue;
    }
    const point = `${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
    if (start < 0) {
      start = i;
      line += `M${point}`;
      area += `M${x(i).toFixed(1)} ${height} L${point}`;
    } else {
      line += `L${point}`;
      area += `L${point}`;
    }
  }
  flush(n - 1);
  return { line, area };
}

/** Часть текста реплики: обычная или подсвеченная фраза. */
export type Piece = { text: string; kind: TranscriptHit["kind"] | null };

function normalize(text: string): string {
  // Та же нормализация, что в словаре на сервере; длина строки не меняется, поэтому позиции совпадают
  return text.toLowerCase().replace(/ё/g, "е");
}

/** Разбивает реплику на куски, подсвечивая найденные фразы затруднения. */
export function highlight(text: string, hits: TranscriptHit[]): Piece[] {
  const lower = normalize(text);
  const spans: Array<{ from: number; to: number; kind: TranscriptHit["kind"] }> = [];
  for (const hit of hits) {
    const phrase = normalize(hit.phrase);
    if (!phrase) continue;
    let from = lower.indexOf(phrase);
    while (from !== -1 && spans.some((s) => from < s.to && from + phrase.length > s.from)) {
      from = lower.indexOf(phrase, from + 1);
    }
    if (from !== -1) spans.push({ from, to: from + phrase.length, kind: hit.kind });
  }
  spans.sort((a, b) => a.from - b.from);
  const pieces: Piece[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.from > cursor) pieces.push({ text: text.slice(cursor, span.from), kind: null });
    pieces.push({ text: text.slice(span.from, span.to), kind: span.kind });
    cursor = span.to;
  }
  if (cursor < text.length) pieces.push({ text: text.slice(cursor), kind: null });
  return pieces.length > 0 ? pieces : [{ text, kind: null }];
}

/** Реплики, в которых есть фразы затруднения респондента. */
export function troubleSegments(segments: TranscriptSegment[]): TranscriptSegment[] {
  return segments.filter(
    (segment) =>
      segment.speaker === "respondent" && (segment.hits ?? []).some((hit) => hit.kind !== "positive"),
  );
}

/** Секунды из миллисекунд для подписей: до десятых для коротких, целые для длинных. */
export function seconds(ms: number | null): string {
  if (ms === null) return "—";
  const s = ms / 1000;
  return s < 10 ? s.toFixed(1).replace(".", ",") : String(Math.round(s));
}

export function percent(value: number | null): string {
  return value === null ? "—" : `${Math.round(value * 100)}%`;
}

/** Строки таблицы этапов для выгрузки в CSV (разделитель — запятая, как в marks.csv). */
export function stagesCsv(report: InsightReport): string {
  const head = [
    "stage",
    "start_s",
    "duration_s",
    "index",
    "level",
    "confidence",
    ...COMPONENT_KEYS.map((key) => `score_${key}`),
    "respondent_share",
    "answer_latency_median_s",
    "slow_answers",
    "moments",
  ];
  const cell = (value: string | number | null) => {
    if (value === null) return "";
    const text = String(value);
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const rows = report.stages.map((stage) => {
    const byKey = new Map(stage.components.map((c) => [c.key, c.score]));
    const conv: ConversationStats = stage.conversation;
    return [
      stageTitle(stage),
      Math.round(stage.offset_ms / 1000),
      Math.round(stage.duration_ms / 1000),
      stage.index === null ? null : Math.round(stage.index),
      stage.level,
      Math.round(stage.confidence * 100) / 100,
      ...COMPONENT_KEYS.map((key) => {
        const score = byKey.get(key);
        return score === null || score === undefined ? null : Math.round(score);
      }),
      conv.respondent_share === null ? null : Math.round(conv.respondent_share * 100) / 100,
      conv.answer_latency_median_ms === null ? null : Math.round(conv.answer_latency_median_ms / 100) / 10,
      conv.slow_answers,
      stage.moment_ids.length,
    ].map(cell);
  });
  return `﻿${[head, ...rows].map((row) => row.join(",")).join("\r\n")}\r\n`;
}
