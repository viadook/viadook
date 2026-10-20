import type { MarkOut, PauseInterval, StageOut } from "@/api/generated/types.gen";
import { offsetMs } from "./timeline";

/** Метка на общей шкале: у точечной `endMs` равен `null`. */
export type TimelineMark = {
  id: string;
  kind: MarkOut["kind"];
  startMs: number;
  endMs: number | null;
  label: string | null;
  stage: string | null;
  /** 0 — группа сценария, 1 — подэтап, `null` — метка без этапа. */
  depth: number | null;
  comment: string | null;
};

export type TimelinePause = {
  fromMs: number;
  toMs: number;
  lost: string[];
};

/** Названия этапов и подэтапов: «Этап» и «Этап / Подэтап» по id. */
export function stageTitles(stages: StageOut[]): Map<string, string> {
  const titles = new Map<string, string>();
  for (const stage of stages) {
    titles.set(stage.id, stage.title);
    for (const child of stage.children) titles.set(child.id, `${stage.title} / ${child.title}`);
  }
  return titles;
}

/** Уровень этапа: 0 — группа, 1 — подэтап. */
export function stageDepths(stages: StageOut[]): Map<string, number> {
  const depths = new Map<string, number>();
  for (const stage of stages) {
    depths.set(stage.id, 0);
    for (const child of stage.children) depths.set(child.id, 1);
  }
  return depths;
}

export function buildMarks(
  marks: MarkOut[],
  originIso: string,
  titles: Map<string, string>,
  depths: Map<string, number> = new Map(),
): TimelineMark[] {
  return marks
    .map((mark) => ({
      id: mark.id,
      kind: mark.kind,
      startMs: Math.max(0, offsetMs(mark.started_at, originIso)),
      endMs: mark.ended_at ? Math.max(0, offsetMs(mark.ended_at, originIso)) : null,
      label: mark.label,
      stage: mark.stage_id ? (titles.get(mark.stage_id) ?? null) : null,
      depth: mark.stage_id ? (depths.get(mark.stage_id) ?? 0) : null,
      comment: mark.comment,
    }))
    .sort((a, b) => a.startMs - b.startMs);
}

/** Незакрытая пауза тянется до конца шкалы. `lost` — «устройство · источник» для подсказки. */
export function buildPauses(pauses: PauseInterval[], originIso: string, totalMs: number): TimelinePause[] {
  return pauses.map((pause) => ({
    fromMs: Math.max(0, offsetMs(pause.start, originIso)),
    toMs: pause.end ? Math.max(0, offsetMs(pause.end, originIso)) : totalMs,
    lost: pause.lost.flatMap((item) => {
      const source = item.source;
      return typeof source === "string" ? [source] : [];
    }),
  }));
}

/** Заголовок метки: своё название, иначе этап, иначе общий текст. */
export function markName(mark: TimelineMark, fallback: string): string {
  return mark.label ?? mark.stage ?? fallback;
}
