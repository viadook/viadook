import type { InsightReport, StageInsight, TranscriptSegment } from "@/api/generated/types.gen";
import { formatClock } from "@/features/results/timeline";
import { stageTitle } from "./model";

export type TrackGroup = "bottleneck" | "disorientation" | "strain" | "dialogue" | "quality";
export type TrackKind = "binary" | "ratio" | "line" | "impulse";
export type PresetKey = "overview" | "bottleneck" | "disorientation" | "strain" | "dialogue" | "all";

export type TrackDef = {
  key: string;
  group: TrackGroup;
  kind: TrackKind;
  color: string;
  min?: number;
  max?: number;
  /** Минимальный размах шкалы при автомасштабе, чтобы фоновый шум не раздувался на всю высоту. */
  minSpan?: number;
  unit?: "percent" | "db" | "st" | "syl_s" | "deg_s" | "per_s" | "count" | "bool";
  eventKeys?: string[];
};

export const TRACK_GROUPS: TrackGroup[] = ["bottleneck", "disorientation", "strain", "dialogue", "quality"];

export const TRACK_CATALOG: TrackDef[] = [
  // 1. Когнитивный стопор и планирование (Chen et al., 2016)
  {
    key: "hesitation_stall",
    group: "bottleneck",
    kind: "ratio",
    color: "#e11d48",
    min: 0,
    max: 1,
    unit: "percent",
  },
  {
    key: "voice_pause_ratio",
    group: "bottleneck",
    kind: "ratio",
    color: "#d97706",
    min: 0,
    max: 1,
    unit: "percent",
  },
  {
    key: "words_fillers",
    group: "bottleneck",
    kind: "impulse",
    color: "#c026d3",
    min: 0,
    unit: "count",
    eventKeys: ["words_confusion", "words_frustration", "words_positive"],
  },

  // 2. Дезориентация и визуальный поиск (Chen et al., 2016)
  {
    key: "screen_activity",
    group: "disorientation",
    kind: "line",
    color: "#0284c7",
    min: 0,
    max: 1,
    unit: "percent",
    eventKeys: ["screen_revisits", "screen_bursts"],
  },
  { key: "face_gaze_motion", group: "disorientation", kind: "line", color: "#0891b2", min: 0, unit: "per_s" },
  {
    key: "face_gaze_off",
    group: "disorientation",
    kind: "ratio",
    color: "#ea580c",
    min: 0,
    max: 1,
    unit: "percent",
  },
  { key: "face_head_motion", group: "disorientation", kind: "line", color: "#be123c", min: 0, unit: "deg_s" },

  // 3. Ментальное усилие и напряжение (Grafsgaard et al., 2013; Barrett et al., 2019; Boersma, 1993)
  {
    key: "face_brow_tension",
    group: "strain",
    kind: "line",
    color: "#dc2626",
    min: 0,
    minSpan: 0.08,
    unit: "percent",
  },
  {
    key: "face_mouth_tension",
    group: "strain",
    kind: "line",
    color: "#b45309",
    min: 0,
    minSpan: 0.08,
    unit: "percent",
  },
  {
    key: "face_blink_rate",
    group: "strain",
    kind: "impulse",
    color: "#4f46e5",
    min: 0,
    max: 3,
    unit: "per_s",
  },
  { key: "face_size_ratio", group: "strain", kind: "line", color: "#0f766e", minSpan: 0.04, unit: "percent" },
  { key: "voice_f0_st", group: "strain", kind: "line", color: "#9333ea", unit: "st" },
  { key: "voice_alpha_ratio", group: "strain", kind: "line", color: "#7e22ce", minSpan: 4, unit: "db" },
  { key: "voice_rms_db", group: "strain", kind: "line", color: "#0369a1", min: -60, max: 0, unit: "db" },

  // 4. Ход диалога и контекст (Oviatt, 2006)
  {
    key: "speech_respondent",
    group: "dialogue",
    kind: "ratio",
    color: "#2563eb",
    min: 0,
    max: 1,
    unit: "percent",
  },
  {
    key: "speech_interviewer",
    group: "dialogue",
    kind: "ratio",
    color: "#7c3aed",
    min: 0,
    max: 1,
    unit: "percent",
  },
  {
    key: "speech_overlap",
    group: "dialogue",
    kind: "ratio",
    color: "#f59e0b",
    min: 0,
    max: 1,
    unit: "percent",
  },
  {
    key: "voice_speech_rate",
    group: "dialogue",
    kind: "line",
    color: "#0d9488",
    min: 0,
    max: 10,
    unit: "syl_s",
  },
  {
    key: "face_smile",
    group: "dialogue",
    kind: "line",
    color: "#15803d",
    min: 0,
    minSpan: 0.08,
    unit: "percent",
  },

  // 5. Служебная группа: качество записи и доступность каналов (abstain)
  {
    key: "face_presence",
    group: "quality",
    kind: "ratio",
    color: "#16a34a",
    min: 0,
    max: 1,
    unit: "percent",
  },
  {
    key: "device_respondent_mic",
    group: "quality",
    kind: "binary",
    color: "#10b981",
    min: 0,
    max: 1,
    unit: "bool",
  },
  {
    key: "device_respondent_camera",
    group: "quality",
    kind: "binary",
    color: "#059669",
    min: 0,
    max: 1,
    unit: "bool",
  },
  {
    key: "device_respondent_screen",
    group: "quality",
    kind: "binary",
    color: "#0ea5e9",
    min: 0,
    max: 1,
    unit: "bool",
  },
  {
    key: "device_interviewer_mic",
    group: "quality",
    kind: "binary",
    color: "#6366f1",
    min: 0,
    max: 1,
    unit: "bool",
  },
  {
    key: "device_interviewer_camera",
    group: "quality",
    kind: "binary",
    color: "#8b5cf6",
    min: 0,
    max: 1,
    unit: "bool",
  },
];

export const PRESET_KEYS: Record<PresetKey, string[]> = {
  overview: [
    "hesitation_stall",
    "words_fillers",
    "screen_activity",
    "face_gaze_motion",
    "face_head_motion",
    "face_brow_tension",
    "face_mouth_tension",
    "voice_f0_st",
    "speech_respondent",
    "voice_speech_rate",
  ],
  bottleneck: TRACK_CATALOG.filter((t) => t.group === "bottleneck").map((t) => t.key),
  disorientation: TRACK_CATALOG.filter((t) => t.group === "disorientation").map((t) => t.key),
  strain: TRACK_CATALOG.filter((t) => t.group === "strain").map((t) => t.key),
  dialogue: TRACK_CATALOG.filter((t) => t.group === "dialogue").map((t) => t.key),
  all: TRACK_CATALOG.map((t) => t.key),
};

/** Пастельные фоновые полосы для визуального разделения шагов сценария. */
export const STAGE_BAND_STYLES = [
  { bg: "rgba(59, 130, 246, 0.06)", header: "rgba(59, 130, 246, 0.14)", border: "rgba(59, 130, 246, 0.35)" },
  { bg: "rgba(16, 185, 129, 0.06)", header: "rgba(16, 185, 129, 0.14)", border: "rgba(16, 185, 129, 0.35)" },
  { bg: "rgba(245, 158, 11, 0.06)", header: "rgba(245, 158, 11, 0.14)", border: "rgba(245, 158, 11, 0.35)" },
  { bg: "rgba(168, 85, 247, 0.06)", header: "rgba(168, 85, 247, 0.14)", border: "rgba(168, 85, 247, 0.35)" },
  { bg: "rgba(244, 63, 94, 0.06)", header: "rgba(244, 63, 94, 0.14)", border: "rgba(244, 63, 94, 0.35)" },
  { bg: "rgba(6, 182, 212, 0.06)", header: "rgba(6, 182, 212, 0.14)", border: "rgba(6, 182, 212, 0.35)" },
];

export const EVENT_COLORS: Record<string, string> = {
  screen_revisits: "#e11d48",
  screen_bursts: "#0284c7",
  words_confusion: "#dc2626",
  words_frustration: "#ea580c",
  words_positive: "#16a34a",
  marks: "#7c3aed",
};

/** Возвращает ряд значений дорожки с фолбэком на старые поля `Series`. */
export function getTrackValues(report: InsightReport, key: string): Array<number | null> | null {
  const tracks = report.series.tracks ?? {};
  const direct = tracks[key];
  if (direct && direct.length > 0) return direct;
  if (key === "speech_respondent" && report.series.respondent_speech.length > 0) {
    return report.series.respondent_speech;
  }
  if (key === "speech_interviewer" && report.series.interviewer_speech.length > 0) {
    return report.series.interviewer_speech;
  }
  if (key === "screen_activity" && report.series.screen_activity.length > 0) {
    return report.series.screen_activity;
  }
  return null;
}

export function hasAnyFinite(values: Array<number | null> | null): boolean {
  if (!values) return false;
  return values.some((v) => v !== null && v !== undefined && Number.isFinite(v));
}

export function trackMedian(values: Array<number | null>): number | null {
  const nums = values.filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
  if (nums.length === 0) return null;
  nums.sort((a, b) => a - b);
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

export function trackBounds(values: Array<number | null>, def: TrackDef): { min: number; max: number } {
  let lo = def.min ?? Number.POSITIVE_INFINITY;
  let hi = def.max ?? Number.NEGATIVE_INFINITY;
  if (def.min === undefined || def.max === undefined) {
    for (const v of values) {
      if (v === null || !Number.isFinite(v)) continue;
      if (def.min === undefined && v < lo) lo = v;
      if (def.max === undefined && v > hi) hi = v;
    }
  }
  if (!Number.isFinite(lo)) lo = 0;
  if (!Number.isFinite(hi)) hi = 1;
  const minSpan = def.minSpan ?? 1e-3;
  if (hi - lo < minSpan) hi = lo + minSpan;
  return { min: lo, max: hi };
}

export function yForValue(v: number, min: number, max: number, height: number): number {
  const span = Math.max(max - min, 1e-6);
  const pad = 3;
  const usableH = Math.max(height - pad * 2, 1);
  const t = Math.min(1, Math.max(0, (v - min) / span));
  return height - pad - t * usableH;
}

export function normalizedPaths(
  values: Array<number | null>,
  min: number,
  max: number,
  width: number,
  height: number,
  baseline?: number | null,
): { line: string; area: string; baselineY: number | null } {
  const n = values.length;
  if (n === 0) return { line: "", area: "", baselineY: null };
  const x = (i: number) => (n === 1 ? 0 : (i / (n - 1)) * width);
  const y = (v: number) => yForValue(v, min, max, height);
  const baseY =
    baseline !== null && baseline !== undefined && Number.isFinite(baseline) ? y(baseline) : height;
  let line = "";
  let area = "";
  let start = -1;
  const flush = (end: number) => {
    if (start < 0) return;
    area += `L${x(end).toFixed(1)} ${baseY.toFixed(1)} Z`;
    start = -1;
  };
  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (v === null || v === undefined || !Number.isFinite(v)) {
      flush(i - 1);
      continue;
    }
    const px = x(i).toFixed(1);
    const py = y(v).toFixed(1);
    if (start < 0) {
      start = i;
      line += `M${px} ${py}`;
      area += `M${px} ${baseY.toFixed(1)} L${px} ${py}`;
    } else {
      line += `L${px} ${py}`;
      area += `L${px} ${py}`;
    }
  }
  flush(n - 1);
  return {
    line,
    area,
    baselineY: baseline !== null && baseline !== undefined && Number.isFinite(baseline) ? baseY : null,
  };
}

export function formatAxisTick(value: number, def: TrackDef): string {
  switch (def.unit) {
    case "percent":
      return `${Math.round(value * 100)}%`;
    case "db":
      return `${Math.round(value)}дБ`;
    case "st":
      return `${value.toFixed(1)}пт`;
    case "syl_s":
      return `${value.toFixed(0)}сл/с`;
    case "deg_s":
      return `${Math.round(value)}°/с`;
    case "per_s":
      return `${value.toFixed(1)}/с`;
    case "count":
      return String(Math.round(value));
    case "bool":
      return value >= 0.5 ? "1" : "0";
    default:
      return value.toFixed(1);
  }
}

export function stageAtSecond(stages: StageInsight[], second: number): StageInsight | null {
  const ms = second * 1000 + 500;
  let best: StageInsight | null = null;
  for (const stage of stages) {
    if (stage.offset_ms <= ms && ms < stage.end_offset_ms) {
      if (best === null || stage.path.length > best.path.length) {
        best = stage;
      }
    }
  }
  return best;
}

export function formatTrackValue(
  value: number | null | undefined,
  def: TrackDef,
  onLabel: string,
  offLabel: string,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  switch (def.unit) {
    case "bool":
      return value >= 0.5 ? onLabel : offLabel;
    case "percent":
      return `${Math.round(value * 100)}%`;
    case "db":
      return `${value.toFixed(1)} дБ`;
    case "st":
      return `${value.toFixed(1)} пт`;
    case "syl_s":
      return `${value.toFixed(1)} сл/с`;
    case "deg_s":
      return `${value.toFixed(1)} °/с`;
    case "per_s":
      return `${value.toFixed(2)} /с`;
    case "count":
      return String(Math.round(value));
    default:
      return value.toFixed(2);
  }
}

export function transcriptAtSecond(segments: TranscriptSegment[], second: number): TranscriptSegment[] {
  const startMs = second * 1000;
  const endMs = startMs + 1000;
  return segments.filter((seg) => seg.offset_ms < endMs && seg.end_offset_ms > startMs);
}

/** Посекундная матрица всех дорожек для выгрузки в CSV (UTF-8 BOM). */
export function tracksCsv(report: InsightReport, transcript: TranscriptSegment[] = []): string {
  const totalSeconds = Math.max(report.series.difficulty.length, Math.ceil(report.duration_ms / 1000));
  const activeDefs = TRACK_CATALOG.filter((def) => getTrackValues(report, def.key) !== null);
  const pauseSeries = report.series.tracks?.interview_pause ?? null;
  const hasTranscript = transcript.length > 0;
  const head = [
    "second",
    "time",
    "stage",
    "pause",
    "difficulty",
    ...activeDefs.map((d) => d.key),
    ...(hasTranscript ? ["transcript"] : []),
  ];
  const cell = (value: string | number | null | undefined) => {
    if (value === null || value === undefined) return "";
    const text = String(value);
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const rows: string[][] = [];
  for (let s = 0; s < totalSeconds; s++) {
    const stage = stageAtSecond(report.stages, s);
    const pause = pauseSeries?.[s] ?? 0;
    const diff = report.series.difficulty[s] ?? null;
    const spoken = hasTranscript
      ? transcriptAtSecond(transcript, s)
          .map((seg) => `${seg.speaker}: ${seg.text}`)
          .join(" | ")
      : null;
    rows.push(
      [
        s,
        formatClock(s * 1000),
        stage ? stageTitle(stage) : "",
        pause >= 0.5 ? 1 : 0,
        diff,
        ...activeDefs.map((def) => getTrackValues(report, def.key)?.[s] ?? null),
        ...(hasTranscript ? [spoken] : []),
      ].map(cell),
    );
  }
  return `\uFEFF${[head, ...rows].map((row) => row.join(",")).join("\r\n")}\r\n`;
}

/**
 * Структурированный «Мультимодальный транскрипт» с детерминированными агрегатами и source_id
 * для трассируемой подачи в LLM (паттерн Turbeville et al., ACM ICMI 2024).
 */
export function multimodalTranscriptJson(
  report: InsightReport,
  transcript: TranscriptSegment[] = [],
): string {
  const keyTracks = [
    "hesitation_stall",
    "voice_pause_ratio",
    "voice_speech_rate",
    "voice_f0_st",
    "voice_alpha_ratio",
    "face_brow_tension",
    "face_gaze_motion",
    "face_head_motion",
    "screen_activity",
  ];
  const snapshotAt = (ms: number) => {
    const sec = Math.max(0, Math.floor(ms / 1000));
    const snap: Record<string, number> = {};
    for (const k of keyTracks) {
      const val = getTrackValues(report, k)?.[sec];
      if (val !== null && val !== undefined && Number.isFinite(val)) {
        snap[k] = Number(val.toFixed(3));
      }
    }
    return snap;
  };

  type TimelineItem = {
    source_id: string;
    type: "stage" | "moment" | "utterance";
    offset_ms: number;
    end_offset_ms: number;
    time: string;
    [key: string]: unknown;
  };

  const timeline: TimelineItem[] = [];
  report.stages.forEach((st, idx) => {
    timeline.push({
      source_id: `stage-${idx + 1}`,
      type: "stage",
      offset_ms: st.offset_ms,
      end_offset_ms: st.end_offset_ms,
      time: formatClock(st.offset_ms),
      title: stageTitle(st),
      index: st.index,
      level: st.level,
      confidence: st.confidence,
    });
  });
  report.moments.forEach((m, idx) => {
    timeline.push({
      source_id: `moment-${idx + 1}`,
      type: "moment",
      offset_ms: m.offset_ms,
      end_offset_ms: m.end_offset_ms,
      time: formatClock(m.offset_ms),
      polarity: m.polarity,
      level: m.level,
      score: m.score,
      modalities: m.modalities,
      signals: m.signals.map((s) => ({ kind: s.kind, strength: s.strength, params: s.params })),
      respondent_quote: m.respondent_quote,
      interviewer_question: m.interviewer_question,
      track_snapshot: snapshotAt(m.offset_ms),
    });
  });
  transcript.forEach((seg, idx) => {
    timeline.push({
      source_id: `utt-${idx + 1}`,
      type: "utterance",
      offset_ms: seg.offset_ms,
      end_offset_ms: seg.end_offset_ms,
      time: formatClock(seg.offset_ms),
      speaker: seg.speaker,
      text: seg.text,
      fillers: seg.fillers,
      hits: (seg.hits ?? []).map((h) => ({ kind: h.kind, phrase: h.phrase })),
      track_snapshot: snapshotAt(seg.offset_ms),
    });
  });
  timeline.sort((a, b) => a.offset_ms - b.offset_ms);

  const payload = {
    schema: "multimodal-transcript/v1",
    methodology:
      "Turbeville et al. (ICMI 2024) traceable multimodal transcript + deterministic rule-based aggregates",
    interview_id: report.interview_id,
    generated_at: report.generated_at,
    duration_ms: report.duration_ms,
    language: report.language,
    deterministic_summary: {
      stages_count: report.stages.length,
      difficulty_moments_count: report.moments.filter((m) => m.polarity === "difficulty").length,
      positive_moments_count: report.moments.filter((m) => m.polarity === "positive").length,
      utterances_count: transcript.length,
      overall_conversation: report.overall,
      modules: report.modules.map((m) => ({ key: m.key, state: m.state, detail: m.detail })),
    },
    timeline,
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}
