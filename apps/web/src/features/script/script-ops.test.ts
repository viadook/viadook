import { describe, expect, it } from "vitest";
import {
  addStage,
  addSubstage,
  MAX_STAGES,
  MAX_SUBSTAGES,
  MAX_TITLE_LENGTH,
  moveStage,
  moveSubstage,
  normalizeScript,
  removeStage,
  removeSubstage,
  renameStage,
  renameSubstage,
  type Script,
  scriptFromStages,
  scriptsEqual,
  validateScript,
} from "@/features/script/script-ops";

const base: Script = [
  { title: "A", children: [{ title: "A1" }, { title: "A2" }] },
  { title: "B", children: [] },
];

describe("script-ops", () => {
  it("добавляет этап и подэтап без изменения исходного массива", () => {
    const withStage = addStage(base, "C");
    expect(withStage.map((s) => s.title)).toEqual(["A", "B", "C"]);
    expect(base).toHaveLength(2);
    expect(addSubstage(base, 1, "B1")[1]?.children).toEqual([{ title: "B1" }]);
  });

  it("не превышает пределы по числу этапов и подэтапов", () => {
    const full = Array.from({ length: MAX_STAGES }, (_, i) => ({ title: `S${i}`, children: [] }));
    expect(addStage(full)).toHaveLength(MAX_STAGES);
    const manyChildren: Script = [
      { title: "A", children: Array.from({ length: MAX_SUBSTAGES }, (_, i) => ({ title: `c${i}` })) },
    ];
    expect(addSubstage(manyChildren, 0)[0]?.children).toHaveLength(MAX_SUBSTAGES);
  });

  it("удаляет этап и подэтап", () => {
    expect(removeStage(base, 0).map((s) => s.title)).toEqual(["B"]);
    expect(removeSubstage(base, 0, 0)[0]?.children).toEqual([{ title: "A2" }]);
  });

  it("двигает вверх и вниз, на границах ничего не меняет", () => {
    expect(moveStage(base, 0, 1).map((s) => s.title)).toEqual(["B", "A"]);
    expect(moveStage(base, 0, -1).map((s) => s.title)).toEqual(["A", "B"]);
    expect(moveStage(base, 1, 1).map((s) => s.title)).toEqual(["A", "B"]);
    expect(moveSubstage(base, 0, 1, -1)[0]?.children).toEqual([{ title: "A2" }, { title: "A1" }]);
    expect(moveSubstage(base, 0, 0, -1)[0]?.children).toEqual([{ title: "A1" }, { title: "A2" }]);
  });

  it("переименовывает", () => {
    expect(renameStage(base, 1, "Новый")[1]?.title).toBe("Новый");
    expect(renameSubstage(base, 0, 1, "X")[0]?.children?.[1]?.title).toBe("X");
  });

  it("проверяет пустые и слишком длинные названия", () => {
    expect(validateScript(base)).toEqual([]);
    const bad: Script = [
      { title: "  ", children: [{ title: "ok" }, { title: "x".repeat(MAX_TITLE_LENGTH + 1) }] },
      { title: "x".repeat(MAX_TITLE_LENGTH), children: [{ title: "" }] },
    ];
    expect(validateScript(bad)).toEqual([
      { code: "title_empty", stage: 0 },
      { code: "title_too_long", stage: 0, substage: 1 },
      { code: "title_empty", stage: 1, substage: 0 },
    ]);
  });

  it("сообщает о превышении числа этапов", () => {
    const tooMany = Array.from({ length: MAX_STAGES + 1 }, (_, i) => ({ title: `S${i}`, children: [] }));
    expect(validateScript(tooMany)).toContainEqual({ code: "too_many_stages" });
  });

  it("нормализует пробелы и сравнивает сценарии", () => {
    const messy: Script = [{ title: " A ", children: [{ title: " A1 " }, { title: "A2" }] }, { title: "B" }];
    expect(normalizeScript(messy)).toEqual(base);
    expect(scriptsEqual(messy, base)).toBe(true);
    expect(scriptsEqual(renameStage(base, 0, "Z"), base)).toBe(false);
  });

  it("убирает служебные поля ответа API", () => {
    const stages = [{ id: "1", position: 0, title: "A", children: [{ id: "2", position: 0, title: "A1" }] }];
    expect(scriptFromStages(stages)).toEqual([{ title: "A", children: [{ title: "A1" }] }]);
  });
});
