import type {
  EventOut,
  InterviewStatus,
  MarkOut,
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
  const total = Math.floor(ms / 1000);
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

export interface PauseInterval {
  start: string;
  /** `null` — пауза ещё идёт. */
  end: string | null;
}

/** Интервалы паузы по событиям `interview_paused` / `interview_resumed`. */
export function pauseIntervals(events: EventOut[]): PauseInterval[] {
  const result: PauseInterval[] = [];
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (event.type === "interview_paused") {
      result.push({ start: event.at, end: null });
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
  | { kind: "pause"; key: string; at: string; end: string | null };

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
      (pause): FeedItem => ({ kind: "pause", key: `pause:${pause.start}`, at: pause.start, end: pause.end }),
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

/** Незакрытый интервал по этапу — для переключения «Начать» / «Закончить». */
export function openIntervalFor(marks: MarkOut[], stageId: string): MarkOut | undefined {
  return marks.find((m) => m.kind === "interval" && m.stage_id === stageId && m.ended_at === null);
}
