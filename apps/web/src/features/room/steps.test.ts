import { describe, expect, it } from "vitest";
import type { MarkOut, StageOut } from "@/api/generated/types.gen";
import { currentStep, nextStep } from "./timeline";

const stages: StageOut[] = [
  {
    id: "g1",
    title: "Введение",
    position: 0,
    children: [
      { id: "c11", title: "Знакомство", position: 0 },
      { id: "c12", title: "Согласие", position: 1 },
    ],
  },
  { id: "g2", title: "Задачи", position: 1, children: [] },
];

function open(stageId: string): MarkOut {
  return {
    id: `m-${stageId}`,
    kind: "interval",
    stage_id: stageId,
    label: null,
    comment: null,
    started_at: "2026-10-20T10:00:00Z",
    ended_at: null,
  };
}

describe("currentStep / nextStep", () => {
  it("ничего не идёт: следующий — первый подэтап", () => {
    expect(currentStep(stages, [])).toBeNull();
    expect(nextStep(stages, [])?.id).toBe("c11");
  });

  it("подэтап важнее своей группы и даёт путь для подписи", () => {
    const current = currentStep(stages, [open("g1"), open("c11")]);
    expect(current?.id).toBe("c11");
    expect(current?.path).toBe("Введение → Знакомство");
  });

  it("после последнего подэтапа группы переходит к следующей группе", () => {
    expect(nextStep(stages, [open("g1"), open("c12")])?.id).toBe("g2");
  });

  it("сценарий пройден: следующего шага нет", () => {
    expect(nextStep(stages, [open("g2")])).toBeNull();
  });

  it("только группа с подэтапами идёт: дальше первый подэтап", () => {
    expect(nextStep(stages, [open("g1")])?.id).toBe("c11");
  });
});
