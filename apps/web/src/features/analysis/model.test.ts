import { describe, expect, it } from "vitest";
import type { InsightReport, StageInsight } from "@/api/generated/types.gen";
import {
  hardestStage,
  highlight,
  mainDrivers,
  seriesPaths,
  stagesCsv,
  troubleSegments,
  trustLevel,
} from "./model";

const conversation = {
  observed_ms: 60_000,
  respondent_talk_ms: 20_000,
  interviewer_talk_ms: 10_000,
  silence_ms: 30_000,
  respondent_share: 0.667,
  respondent_turns: 3,
  interviewer_turns: 3,
  longest_respondent_turn_ms: 8000,
  longest_interviewer_turn_ms: 4000,
  answer_count: 3,
  answer_latency_median_ms: 2400,
  answer_latency_p90_ms: 5000,
  slow_answers: 1,
  interviewer_interruptions: 0,
  respondent_interruptions: 0,
};

function stage(id: string, index: number | null, extra: Partial<StageInsight> = {}): StageInsight {
  return {
    stage_id: id,
    path: ["Задача", id],
    offset_ms: 0,
    end_offset_ms: 60_000,
    duration_ms: 60_000,
    index,
    level: index === null ? null : index >= 30 ? "high" : "usual",
    confidence: 0.8,
    insufficient_data: index === null,
    components: [{ key: "hesitation", score: 42.4, trust: 0.9, coverage: 1, details: {} }],
    conversation,
    event_counts: {},
    moment_ids: ["m-1"],
    ...extra,
  };
}

describe("hardestStage", () => {
  it("берёт этап с наибольшим индексом и пропускает этапы без оценки", () => {
    const stages = [stage("a", 12), stage("b", 55), stage("c", null), stage("d", 31)];
    expect(hardestStage(stages)?.stage_id).toBe("b");
  });

  it("без оценённых этапов возвращает null", () => {
    expect(hardestStage([stage("a", null)])).toBeNull();
  });
});

describe("mainDrivers", () => {
  it("берёт составляющие с наибольшим вкладом (доверие × балл), не больше двух", () => {
    const s = stage("a", 40, {
      components: [
        { key: "hesitation", score: 50, trust: 0.9, coverage: 1, details: {} },
        { key: "words", score: 40, trust: 0.85, coverage: 1, details: {} },
        { key: "voice", score: 60, trust: 0.5, coverage: 1, details: {} },
        { key: "face", score: null, trust: 0.5, coverage: 0, details: {} },
      ],
    });
    // 45, 34, 30: все не меньше половины наибольшего, но показываем два главных
    expect(mainDrivers(s)).toEqual(["hesitation", "words"]);
  });

  it("слабый вклад не попадает; без баллов — пусто", () => {
    const s = stage("a", 20, {
      components: [
        { key: "hesitation", score: 60, trust: 0.9, coverage: 1, details: {} },
        { key: "screen", score: 20, trust: 0.5, coverage: 1, details: {} },
      ],
    });
    expect(mainDrivers(s)).toEqual(["hesitation"]);
    expect(mainDrivers(stage("b", 0, { components: [] }))).toEqual([]);
  });
});

describe("trustLevel", () => {
  it("переводит confidence в слова по порогам 0,7 и 0,4", () => {
    expect(trustLevel(0.9)).toBe("high");
    expect(trustLevel(0.7)).toBe("high");
    expect(trustLevel(0.5)).toBe("medium");
    expect(trustLevel(0.39)).toBe("low");
  });
});

describe("seriesPaths", () => {
  it("разрывает линию на пропусках, а заливку замыкает на дне графика", () => {
    const { line, area } = seriesPaths([0, 100, null, 50, 50], 4, 100);
    expect(line).toBe("M0.0 100.0L1.0 0.0M3.0 50.0L4.0 50.0");
    expect(area).toBe("M0.0 100 L0.0 100.0L1.0 0.0L1.0 100 ZM3.0 100 L3.0 50.0L4.0 50.0L4.0 100 Z");
  });

  it("пустой ряд — пустые пути; значения за пределами 0–100 обрезаются", () => {
    expect(seriesPaths([], 10, 10)).toEqual({ line: "", area: "" });
    expect(seriesPaths([150, -20], 10, 10).line).toBe("M0.0 0.0L10.0 10.0");
  });
});

describe("highlight", () => {
  it("подсвечивает фразы по позициям, не зависит от регистра и «ё»", () => {
    const pieces = highlight("Я не Понимаю, куда нажать", [
      { kind: "confusion", phrase: "не понимаю", offset_ms: 0 },
      { kind: "confusion", phrase: "куда нажать", offset_ms: 0 },
    ]);
    expect(pieces).toEqual([
      { text: "Я ", kind: null },
      { text: "не Понимаю", kind: "confusion" },
      { text: ", ", kind: null },
      { text: "куда нажать", kind: "confusion" },
    ]);
  });

  it("повторная фраза подсвечивается в другом месте, а не поверх прежней; без попаданий — одна часть", () => {
    const pieces = highlight("долго, очень долго", [
      { kind: "frustration", phrase: "долго", offset_ms: 0 },
      { kind: "frustration", phrase: "долго", offset_ms: 0 },
    ]);
    expect(pieces.filter((p) => p.kind).map((p) => p.text)).toEqual(["долго", "долго"]);
    expect(highlight("ничего", [{ kind: "positive", phrase: "здорово", offset_ms: 0 }])).toEqual([
      { text: "ничего", kind: null },
    ]);
  });
});

describe("troubleSegments", () => {
  it("оставляет только реплики респондента с фразами затруднения", () => {
    const base = { track_id: "t", offset_ms: 0, end_offset_ms: 1, confidence: 1, fillers: 0 };
    const list = troubleSegments([
      { ...base, speaker: "respondent", text: "а", hits: [{ kind: "confusion", phrase: "а", offset_ms: 0 }] },
      { ...base, speaker: "respondent", text: "б", hits: [{ kind: "positive", phrase: "б", offset_ms: 0 }] },
      {
        ...base,
        speaker: "interviewer",
        text: "в",
        hits: [{ kind: "confusion", phrase: "в", offset_ms: 0 }],
      },
    ]);
    expect(list.map((s) => s.text)).toEqual(["а"]);
  });
});

describe("stagesCsv", () => {
  it("пишет BOM, заголовок и строку на этап; кавычки и запятые экранирует", () => {
    const report = { stages: [stage("a", 42.4, { path: ['Задача "1", шаг'] })] } as unknown as InsightReport;
    const [head, row] = stagesCsv(report).slice(1).trim().split("\r\n");
    expect(head?.startsWith("stage,start_s,duration_s,index,level,confidence,score_hesitation")).toBe(true);
    expect(row).toBe('"Задача ""1"", шаг",0,60,42,high,0.8,42,,,,,0.67,2.4,1,1');
  });
});
