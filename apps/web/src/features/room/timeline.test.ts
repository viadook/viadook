import { describe, expect, it } from "vitest";
import type { EventOut, MarkOut, SourceOut, StageOut } from "@/api/generated/types.gen";
import {
  buildFeed,
  canStartInterview,
  formatElapsed,
  type HotkeyEventLike,
  isMarkHotkey,
  lostFromPayload,
  lowerFirst,
  mergeEvents,
  missingSources,
  openIntervalFor,
  pauseIntervals,
  pauseReasonItems,
  roomActions,
  runningTime,
  serverNowMs,
  stageTitles,
  uniqueTexts,
} from "./timeline";

const START = "2026-10-20T10:00:00Z";

const event = (
  seq: number,
  type: EventOut["type"],
  at: string,
  payload: EventOut["payload"] = {},
): EventOut => ({ seq, at, type, actor: "system", payload });

const mark = (id: string, patch: Partial<MarkOut> = {}): MarkOut => ({
  id,
  kind: "point",
  stage_id: null,
  label: null,
  comment: null,
  started_at: START,
  ended_at: null,
  ...patch,
});

describe("formatElapsed", () => {
  it("форматирует мм:сс от начала по времени сервера", () => {
    expect(formatElapsed("2026-10-20T10:00:00Z", START)).toBe("00:00");
    expect(formatElapsed("2026-10-20T10:05:07.900Z", START)).toBe("05:07");
    expect(formatElapsed("2026-10-20T10:59:59Z", START)).toBe("59:59");
  });

  it("от часа добавляет часы", () => {
    expect(formatElapsed("2026-10-20T11:02:03Z", START)).toBe("1:02:03");
  });

  it("до начала или без начала — null", () => {
    expect(formatElapsed("2026-10-20T09:59:59Z", START)).toBeNull();
    expect(formatElapsed("2026-10-20T10:00:10Z", null)).toBeNull();
    expect(formatElapsed("не дата", START)).toBeNull();
  });
});

describe("roomActions", () => {
  it("открыть можно только из planned", () => {
    expect(roomActions("planned").canOpen).toBe(true);
    expect(roomActions("waiting").canOpen).toBe(false);
  });

  it("метки и запись — только в running и paused", () => {
    for (const status of ["running", "paused"] as const) {
      expect(roomActions(status)).toMatchObject({
        canMark: true,
        recording: true,
        canStart: false,
        canFinish: true,
      });
    }
    for (const status of ["planned", "waiting", "finished"] as const) {
      expect(roomActions(status).canMark).toBe(false);
      expect(roomActions(status).recording).toBe(false);
    }
  });

  it("старт — только в waiting; завершить и подключаться — в активных", () => {
    expect(roomActions("waiting")).toMatchObject({ canStart: true, canFinish: true, canConnect: true });
    expect(roomActions("planned")).toMatchObject({ canConnect: false, canFinish: false });
    expect(roomActions("finished")).toMatchObject({ canConnect: false, canFinish: false });
  });
});

describe("canStartInterview / missingSources", () => {
  const src = (source: SourceOut["source"], state: SourceOut["state"]): SourceOut => ({
    device: "computer",
    source,
    state,
  });

  it("старт активен, когда все источники live", () => {
    const all = [src("camera", "live"), src("microphone", "live"), src("screen", "live")];
    expect(canStartInterview("waiting", all)).toBe(true);
    expect(canStartInterview("running", all)).toBe(false);
  });

  it("не хватает — список недостающих", () => {
    const some = [src("camera", "live"), src("microphone", "absent"), src("screen", "lost")];
    expect(canStartInterview("waiting", some)).toBe(false);
    expect(missingSources(some)).toEqual(["microphone", "screen"]);
    expect(canStartInterview("waiting", [])).toBe(false);
  });
});

describe("паузы и лента", () => {
  const events = [
    event(1, "interview_started", "2026-10-20T10:00:00Z"),
    event(2, "source_lost", "2026-10-20T10:01:00Z", { source: "screen", reason: "user_stopped" }),
    event(3, "interview_paused", "2026-10-20T10:01:00Z"),
    event(4, "interview_resumed", "2026-10-20T10:02:30Z"),
    event(5, "interview_paused", "2026-10-20T10:04:00Z"),
  ];

  it("собирает интервалы паузы, последняя может быть незакрытой", () => {
    expect(pauseIntervals(events)).toEqual([
      { start: "2026-10-20T10:01:00Z", end: "2026-10-20T10:02:30Z", lost: [] },
      { start: "2026-10-20T10:04:00Z", end: null, lost: [] },
    ]);
  });

  it("причина паузы берётся из payload события и пропускает незнакомое", () => {
    const paused = event(7, "interview_paused", "2026-10-20T10:05:00Z", {
      lost: [{ device: "computer", source: "screen", reason: "user_stopped" }, { source: "tv" }, null],
    });
    expect(pauseIntervals([paused])[0]?.lost).toEqual([{ source: "screen", reason: "user_stopped" }]);
    expect(lostFromPayload({})).toEqual([]);
  });

  it("лента: новые сверху, метки и события вместе, паузы одной строкой", () => {
    const feed = buildFeed(
      [mark("m1", { started_at: "2026-10-20T10:03:00Z", label: "Метка" })],
      [...events, event(6, "mark_created", "2026-10-20T10:03:00Z", { mark_id: "m1" })],
    );
    const keys = feed.map((item) => item.key);
    expect(keys[0]).toBe("pause:2026-10-20T10:04:00Z");
    expect(keys[1]).toBe("mark:m1");
    expect(keys.at(-1)).toBe("event:1");
    // служебные события и сырые paused/resumed в ленту не попадают
    expect(keys).not.toContain("event:3");
    expect(keys).not.toContain("event:4");
    expect(keys).not.toContain("event:6");
    expect(keys).toContain("event:2");
  });
});

describe("mergeEvents", () => {
  it("не дублирует события и сортирует по seq", () => {
    const first = [event(1, "interview_opened", START), event(3, "interview_started", START)];
    const merged = mergeEvents(first, [
      event(2, "respondent_joined", START),
      event(3, "interview_started", START),
    ]);
    expect(merged.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(mergeEvents(merged, [])).toBe(merged);
  });
});

describe("этапы", () => {
  const stages: StageOut[] = [
    { id: "s1", title: "Введение", position: 0, children: [{ id: "c1", title: "Знакомство", position: 0 }] },
    { id: "s2", title: "Задачи", position: 1, children: [] },
  ];

  it("названия этапов и подэтапов по id", () => {
    const titles = stageTitles(stages);
    expect(titles.get("s1")).toBe("Введение");
    expect(titles.get("c1")).toBe("Введение / Знакомство");
  });

  it("находит незакрытый интервал этапа", () => {
    const marks = [
      mark("a", { kind: "interval", stage_id: "s1", ended_at: START }),
      mark("b", { kind: "interval", stage_id: "s1" }),
      mark("c", { kind: "point", stage_id: "s2" }),
    ];
    expect(openIntervalFor(marks, "s1")?.id).toBe("b");
    expect(openIntervalFor(marks, "s2")).toBeUndefined();
  });
});

const src = (source: SourceOut["source"], state: SourceOut["state"], reason?: string): SourceOut => ({
  device: "computer",
  source,
  state,
  reason: reason ?? null,
});

describe("serverNowMs / runningTime", () => {
  it("время сервера плюс прошедшее по часам браузера с получения ответа", () => {
    const received = 1_000_000;
    expect(serverNowMs("2026-10-20T10:00:10Z", received, received + 2500)).toBe(
      Date.parse("2026-10-20T10:00:12.500Z"),
    );
  });

  it("часы браузера, ушедшие назад, не отматывают время", () => {
    expect(serverNowMs("2026-10-20T10:00:10Z", 5000, 4000)).toBe(Date.parse("2026-10-20T10:00:10Z"));
  });

  it("длительность активного интервала мм:сс", () => {
    const now = Date.parse("2026-10-20T10:02:05Z");
    expect(runningTime("2026-10-20T10:00:00Z", now)).toBe("02:05");
    expect(runningTime("2026-10-20T10:03:00Z", now)).toBe("00:00");
  });
});

describe("горячая клавиша M", () => {
  const key = (patch: Partial<HotkeyEventLike> = {}): HotkeyEventLike => ({
    code: "KeyM",
    key: "m",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    defaultPrevented: false,
    ...patch,
  });

  it("срабатывает на странице и на любой раскладке", () => {
    expect(isMarkHotkey(key(), document.body)).toBe(true);
    expect(isMarkHotkey(key({ code: "", key: "ь" }), document.body)).toBe(true);
  });

  it("не срабатывает при вводе в поле, в диалоге и с модификаторами", () => {
    const input = document.createElement("input");
    const area = document.createElement("textarea");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const inside = document.createElement("button");
    dialog.append(inside);
    document.body.append(input, area, dialog);
    expect(isMarkHotkey(key(), input)).toBe(false);
    expect(isMarkHotkey(key(), area)).toBe(false);
    expect(isMarkHotkey(key(), inside)).toBe(false);
    expect(isMarkHotkey(key({ ctrlKey: true }), document.body)).toBe(false);
    expect(isMarkHotkey(key({ repeat: true }), document.body)).toBe(false);
    expect(isMarkHotkey(key({ defaultPrevented: true }), document.body)).toBe(false);
    expect(isMarkHotkey(key({ code: "KeyN", key: "n" }), document.body)).toBe(false);
  });
});

describe("текст причины паузы", () => {
  it("берёт потерянные источники из паузы, иначе — все не live", () => {
    const sources = [src("camera", "live"), src("screen", "lost", "user_stopped")];
    expect(pauseReasonItems(null, sources)).toEqual([{ source: "screen", reason: "user_stopped" }]);
    expect(pauseReasonItems({ since: null, lost: [src("microphone", "lost", "muted")] }, sources)).toEqual([
      { source: "microphone", reason: "muted" },
    ]);
  });

  it("первая буква строчная, повторы убираются", () => {
    expect(lowerFirst("Респондент остановил показ экрана")).toBe("респондент остановил показ экрана");
    expect(lowerFirst("")).toBe("");
    expect(uniqueTexts(["а", "б", "а"])).toEqual(["а", "б"]);
  });
});
