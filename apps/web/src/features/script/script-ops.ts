import type { StageIn } from "@/api/generated/types.gen";

export const MAX_STAGES = 50;
export const MAX_SUBSTAGES = 50;
export const MAX_TITLE_LENGTH = 300;

/** Сценарий в редакторе: те же этапы и подэтапы, что принимает API (два уровня). */
export type Script = StageIn[];

type Substage = { title: string };

export type Direction = -1 | 1;

export type ScriptIssue = {
  code: "title_empty" | "title_too_long" | "too_many_stages" | "too_many_substages";
  stage?: number;
  substage?: number;
};

/** Ошибки конкретной строки: этапа (без `substage`) или подэтапа. */
export function issuesAt(issues: ScriptIssue[], stage: number, substage?: number): ScriptIssue[] {
  return issues.filter((issue) => issue.stage === stage && issue.substage === substage);
}

function substagesOf(stage: StageIn): Substage[] {
  return stage.children ?? [];
}

function moved<T>(items: readonly T[], index: number, direction: Direction): T[] {
  const target = index + direction;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return [...items];
  const next = [...items];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item as T);
  return next;
}

export function addStage(script: Script, title = ""): Script {
  if (script.length >= MAX_STAGES) return script;
  return [...script, { title, children: [] }];
}

export function removeStage(script: Script, index: number): Script {
  return script.filter((_, i) => i !== index);
}

export function moveStage(script: Script, index: number, direction: Direction): Script {
  return moved(script, index, direction);
}

export function renameStage(script: Script, index: number, title: string): Script {
  return script.map((stage, i) => (i === index ? { ...stage, title } : stage));
}

function withChildren(script: Script, index: number, change: (children: Substage[]) => Substage[]): Script {
  return script.map((stage, i) => (i === index ? { ...stage, children: change(substagesOf(stage)) } : stage));
}

export function addSubstage(script: Script, stageIndex: number, title = ""): Script {
  return withChildren(script, stageIndex, (children) =>
    children.length >= MAX_SUBSTAGES ? children : [...children, { title }],
  );
}

export function removeSubstage(script: Script, stageIndex: number, substageIndex: number): Script {
  return withChildren(script, stageIndex, (children) => children.filter((_, i) => i !== substageIndex));
}

export function moveSubstage(
  script: Script,
  stageIndex: number,
  substageIndex: number,
  direction: Direction,
): Script {
  return withChildren(script, stageIndex, (children) => moved(children, substageIndex, direction));
}

export function renameSubstage(
  script: Script,
  stageIndex: number,
  substageIndex: number,
  title: string,
): Script {
  return withChildren(script, stageIndex, (children) =>
    children.map((child, i) => (i === substageIndex ? { ...child, title } : child)),
  );
}

function titleIssue(title: string): "title_empty" | "title_too_long" | null {
  const length = title.trim().length;
  if (length === 0) return "title_empty";
  if (length > MAX_TITLE_LENGTH) return "title_too_long";
  return null;
}

/** Проверки на стороне формы — те же пределы, что в API (пустое название, длина, число этапов). */
export function validateScript(script: Script): ScriptIssue[] {
  const issues: ScriptIssue[] = [];
  if (script.length > MAX_STAGES) issues.push({ code: "too_many_stages" });
  script.forEach((stage, stageIndex) => {
    const stageIssue = titleIssue(stage.title);
    if (stageIssue) issues.push({ code: stageIssue, stage: stageIndex });
    const children = substagesOf(stage);
    if (children.length > MAX_SUBSTAGES) issues.push({ code: "too_many_substages", stage: stageIndex });
    children.forEach((child, substageIndex) => {
      const childIssue = titleIssue(child.title);
      if (childIssue) issues.push({ code: childIssue, stage: stageIndex, substage: substageIndex });
    });
  });
  return issues;
}

/** Обрезает пробелы в названиях перед отправкой в API. */
export function normalizeScript(script: Script): Script {
  return script.map((stage) => ({
    title: stage.title.trim(),
    children: substagesOf(stage).map((child) => ({ title: child.title.trim() })),
  }));
}

/** Сценарий из ответа API (с id и позициями) → вид для редактора и PATCH. */
export function scriptFromStages(
  stages: ReadonlyArray<{ title: string; children?: ReadonlyArray<{ title: string }> }>,
): Script {
  return stages.map((stage) => ({
    title: stage.title,
    children: (stage.children ?? []).map((child) => ({ title: child.title })),
  }));
}

export function scriptsEqual(a: Script, b: Script): boolean {
  return JSON.stringify(normalizeScript(a)) === JSON.stringify(normalizeScript(b));
}
