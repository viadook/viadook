import { describe, expect, it } from "vitest";
import type { MarkOut, PauseInterval, StageOut } from "@/api/generated/types.gen";
import { buildMarks, buildPauses, markName, stageTitles } from "./marks";

const ORIGIN = "2026-10-19T23:00:00.000Z";

const stages: StageOut[] = [
  {
    id: "st1",
    title: "Задача 1",
    position: 1,
    children: [{ id: "sub1", title: "Шаг 2", position: 1 }],
  },
];

function mark(partial: Partial<MarkOut> & { id: string }): MarkOut {
  return {
    kind: "point",
    stage_id: null,
    label: null,
    comment: null,
    started_at: "2026-10-19T23:00:05.000Z",
    ended_at: null,
    ...partial,
  };
}

describe("stageTitles", () => {
  it("подэтап подписывается вместе с этапом", () => {
    const titles = stageTitles(stages);
    expect(titles.get("st1")).toBe("Задача 1");
    expect(titles.get("sub1")).toBe("Задача 1 / Шаг 2");
  });
});

describe("buildMarks", () => {
  it("считает смещения, сортирует и подставляет этап", () => {
    const result = buildMarks(
      [
        mark({
          id: "b",
          started_at: "2026-10-19T23:00:20.000Z",
          kind: "interval",
          ended_at: "2026-10-19T23:00:30.000Z",
        }),
        mark({ id: "a", stage_id: "sub1" }),
      ],
      ORIGIN,
      stageTitles(stages),
    );
    expect(result.map((m) => [m.id, m.startMs, m.endMs, m.stage])).toEqual([
      ["a", 5_000, null, "Задача 1 / Шаг 2"],
      ["b", 20_000, 30_000, null],
    ]);
  });
});

describe("markName", () => {
  it("название, затем этап, затем запасной текст", () => {
    const base = { id: "x", kind: "point", startMs: 0, endMs: null, comment: null } as const;
    expect(markName({ ...base, label: "Своя", stage: "Этап", depth: null }, "Метка")).toBe("Своя");
    expect(markName({ ...base, label: null, stage: "Этап", depth: null }, "Метка")).toBe("Этап");
    expect(markName({ ...base, label: null, stage: null, depth: null }, "Метка")).toBe("Метка");
  });
});

describe("buildPauses", () => {
  it("закрытая пауза и незакрытая до конца шкалы", () => {
    const pauses: PauseInterval[] = [
      {
        start: "2026-10-19T23:00:10.000Z",
        end: "2026-10-19T23:00:15.000Z",
        lost: [{ device: "computer", source: "screen" }],
      },
      { start: "2026-10-19T23:00:40.000Z", end: null, lost: [] },
    ];
    expect(buildPauses(pauses, ORIGIN, 60_000)).toEqual([
      { fromMs: 10_000, toMs: 15_000, lost: ["screen"] },
      { fromMs: 40_000, toMs: 60_000, lost: [] },
    ]);
  });
});
