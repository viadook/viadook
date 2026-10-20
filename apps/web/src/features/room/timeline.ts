import type {
  EventOut,
  InterviewStatus,
  MarkOut,
  PauseOut,
  Source,
  SourceOut,
  StageOut,
} from "@/api/generated/types.gen";

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * «мм:сс от начала» по времени сервера (не по часам браузера). До начала интервью или при
 * непонятной дате — `null`; от часа — `ч:мм:сс`.
 */
export function formatElapsed(at: string, startedAt: string | null | undefined): string | null {
  if (!startedAt) return null;
  const ms = Date.parse(at) - Date.parse(startedAt);
  if (Number.isNaN(ms) || ms < 0) return null;
  return formatClockMs(ms);
}

/** «мм:сс» для длительности в миллисекундах; от часа — `ч:мм:сс`. */
export function formatClockMs(ms: number): string {
  const total = Math.floor(Math.max(ms, 0) / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

export interface RoomActions {
  canOpen: boolean;
  /** Подключаться к комнате LiveKit. */
  canConnect: boolean;
  canStart: boolean;
  canFinish: boolean;
  /** Метки доступны только в `running|paused` (BR-25). */
  canMark: boolean;
  recording: boolean;
}

/** Что доступно ведущему при каждом статусе интервью. */
export function roomActions(status: InterviewStatus): RoomActions {
  const active = status === "waiting" || status === "running" || status === "paused";
  const running = status === "running" || status === "paused";
  return {
    canOpen: status === "planned",
    canConnect: active,
    canStart: status === "waiting",
    canFinish: active,
    canMark: running,
    recording: running,
  };
}

/** Источники респондента, которых не хватает для старта (всё, что не `live`). */
export function missingSources(sources: SourceOut[]): Source[] {
  return sources.filter((s) => s.state !== "live").map((s) => s.source);
}

/** «Начать интервью» активна, когда статус `waiting` и все источники `live`. */
export function canStartInterview(status: InterviewStatus, sources: SourceOut[]): boolean {
  return roomActions(status).canStart && sources.length > 0 && missingSources(sources).length === 0;
}

/** Источник, из-за которого встало интервью, с кодом причины. */
export interface LostSource {
  source: Source;
  reason: string | null;
}

export interface PauseInterval {
  start: string;
  /** `null` — пауза ещё идёт. */
  end: string | null;
  /** Что потерялось к моменту паузы (из события `interview_paused`). */
  lost: LostSource[];
}

const SOURCES: readonly Source[] = ["camera", "microphone", "screen"];

/** Потерянные источники из `payload.lost` события паузы; незнакомые записи пропускаем. */
export function lostFromPayload(payload: EventOut["payload"]): LostSource[] {
  const raw = payload?.lost;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): LostSource[] => {
    const record = item as { source?: unknown; reason?: unknown } | null;
    const source = SOURCES.find((known) => known === record?.source);
    if (!source) return [];
    return [{ source, reason: typeof record?.reason === "string" ? record.reason : null }];
  });
}

/** Интервалы паузы по событиям `interview_paused` / `interview_resumed`. */
export function pauseIntervals(events: EventOut[]): PauseInterval[] {
  const result: PauseInterval[] = [];
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (event.type === "interview_paused") {
      result.push({ start: event.at, end: null, lost: lostFromPayload(event.payload) });
    } else if (event.type === "interview_resumed") {
      const open = result[result.length - 1];
      if (open && open.end === null) open.end = event.at;
    }
  }
  return result;
}

export type FeedItem =
  | { kind: "mark"; key: string; at: string; mark: MarkOut }
  | { kind: "event"; key: string; at: string; event: EventOut }
  | { kind: "pause"; key: string; at: string; end: string | null; lost: LostSource[] };

/** События, которые лента показывает не отдельной строкой (метки видны сами, паузы собираются в интервалы). */
const HIDDEN_EVENTS = new Set<EventOut["type"]>([
  "mark_created",
  "mark_updated",
  "sync_beep",
  "interview_paused",
  "interview_resumed",
]);

/** Лента меток и событий: новые сверху, время — серверное. */
export function buildFeed(marks: MarkOut[], events: EventOut[]): FeedItem[] {
  const items: FeedItem[] = [
    ...marks.map((mark): FeedItem => ({ kind: "mark", key: `mark:${mark.id}`, at: mark.started_at, mark })),
    ...events
      .filter((event) => !HIDDEN_EVENTS.has(event.type))
      .map((event): FeedItem => ({ kind: "event", key: `event:${event.seq}`, at: event.at, event })),
    ...pauseIntervals(events).map(
      (pause): FeedItem => ({
        kind: "pause",
        key: `pause:${pause.start}`,
        at: pause.start,
        end: pause.end,
        lost: pause.lost,
      }),
    ),
  ];
  return items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.key.localeCompare(a.key));
}

/** Объединяет события из очередных ответов `?after=` без повторов, по возрастанию `seq`. */
export function mergeEvents(known: EventOut[], incoming: EventOut[]): EventOut[] {
  if (incoming.length === 0) return known;
  const bySeq = new Map(known.map((event) => [event.seq, event]));
  for (const event of incoming) bySeq.set(event.seq, event);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Название этапа или подэтапа по id — для подписей меток. */
export function stageTitles(stages: StageOut[]): Map<string, string> {
  const titles = new Map<string, string>();
  for (const stage of stages) {
    titles.set(stage.id, stage.title);
    for (const child of stage.children) titles.set(child.id, `${stage.title} / ${child.title}`);
  }
  return titles;
}

/** Шаг сценария: лист дерева (подэтап или группа без подэтапов), на нём «идёт» интервал. */
export interface StageStep {
  id: string;
  title: string;
  /** «Группа → подэтап» для подписей и комментариев. */
  path: string;
}

function flatOrder(stages: StageOut[]): { id: string; title: string; path: string; leaf: boolean }[] {
  return stages.flatMap((stage) => [
    { id: stage.id, title: stage.title, path: stage.title, leaf: stage.children.length === 0 },
    ...stage.children.map((child) => ({
      id: child.id,
      title: child.title,
      path: `${stage.title} → ${child.title}`,
      leaf: true,
    })),
  ]);
}

/** Самый глубокий идущий сейчас этап (подэтап важнее группы) — к нему привязываются комментарии. */
export function currentStep(stages: StageOut[], marks: MarkOut[]): StageStep | null {
  const order = flatOrder(stages);
  const open = new Set(
    marks.filter((m) => m.kind === "interval" && m.ended_at === null && m.stage_id).map((m) => m.stage_id),
  );
  const running = order.filter((item) => open.has(item.id));
  return running.at(-1) ?? null;
}

/** Следующий шаг сценария после текущего (или первый, если ничего не идёт); `null` — сценарий пройден. */
export function nextStep(stages: StageOut[], marks: MarkOut[]): StageStep | null {
  const order = flatOrder(stages);
  const current = currentStep(stages, marks);
  const from = current ? order.findIndex((item) => item.id === current.id) + 1 : 0;
  return order.slice(from).find((item) => item.leaf) ?? null;
}

/** Незакрытый интервал по этапу — для переключения «Начать» / «Закончить». */
export function openIntervalFor(marks: MarkOut[], stageId: string): MarkOut | undefined {
  return marks.find((m) => m.kind === "interval" && m.stage_id === stageId && m.ended_at === null);
}

/** Серверное «сейчас»: время сервера из ответа плюс то, сколько прошло по часам браузера с его получения. */
export function serverNowMs(serverTime: string, receivedAtMs: number, nowMs: number): number {
  const server = Date.parse(serverTime);
  return (Number.isNaN(server) ? receivedAtMs : server) + Math.max(0, nowMs - receivedAtMs);
}

/** Сколько идёт интервал по этапу: «мм:сс» от его начала до серверного «сейчас». */
export function runningTime(startedAt: string, nowMs: number): string {
  const ms = nowMs - Date.parse(startedAt);
  return formatClockMs(Number.isNaN(ms) ? 0 : ms);
}

/** Откуда нельзя ловить горячие клавиши: поля ввода, редактируемый текст, диалоги и меню. */
export function isHotkeyBlocked(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="textbox"]') !== null;
}

export interface HotkeyEventLike {
  code: string;
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  defaultPrevented: boolean;
}

/** Горячая клавиша «M» (на любой раскладке — по физической клавише); не срабатывает в полях и с модификаторами. */
export function isMarkHotkey(event: HotkeyEventLike, target: EventTarget | null): boolean {
  if (event.defaultPrevented || event.repeat) return false;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  const pressed = event.code === "KeyM" || ["m", "ь"].includes(event.key.toLowerCase());
  return pressed && !isHotkeyBlocked(target);
}

/** Причины паузы: потерянные источники из состояния паузы, а если их нет — все источники не в `live`. */
export function pauseReasonItems(
  pause: PauseOut | null,
  sources: SourceOut[],
): Pick<SourceOut, "source" | "reason">[] {
  const lost = pause?.lost.length ? pause.lost : sources.filter((item) => item.state !== "live");
  return lost.map(({ source, reason }) => ({ source, reason }));
}

/** «Респондент остановил…» → «респондент остановил…»: фраза встраивается после двоеточия. */
export function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** Одинаковые причины (два источника по одной причине) в тексте паузы называем один раз. */
export function uniqueTexts(texts: string[]): string[] {
  return texts.filter((text, index) => texts.indexOf(text) === index);
}
