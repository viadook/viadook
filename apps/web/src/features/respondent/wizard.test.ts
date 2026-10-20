import { describe, expect, it } from "vitest";
import type { SourceOut } from "@/api/generated/types.gen";
import {
  activeStepIndex,
  isUnsupportedBrowser,
  pickDevice,
  selectRespondentView,
  sourcesToRestore,
  wizardSteps,
} from "./wizard";

const live = (source: SourceOut["source"]): SourceOut => ({ device: "computer", source, state: "live" });
const lost = (source: SourceOut["source"], reason = "user_stopped"): SourceOut => ({
  device: "computer",
  source,
  state: "lost",
  reason,
});
const absent = (source: SourceOut["source"]): SourceOut => ({ device: "computer", source, state: "absent" });

describe("wizardSteps", () => {
  it("строит нумерованные шаги из источников профиля «Компьютер»", () => {
    const steps = wizardSteps([{ device: "computer", sources: ["camera", "microphone", "screen"] }]);
    expect(steps).toEqual([
      { number: 1, source: "camera" },
      { number: 2, source: "microphone" },
      { number: 3, source: "screen" },
    ]);
  });

  it("берёт компьютер, а не первое устройство, и не повторяет источники", () => {
    const steps = wizardSteps([
      { device: "phone", sources: ["camera"] },
      { device: "computer", sources: ["screen", "screen", "microphone"] },
    ]);
    expect(steps).toEqual([
      { number: 1, source: "screen" },
      { number: 2, source: "microphone" },
    ]);
  });

  it("пустой профиль — нет шагов", () => {
    expect(wizardSteps([])).toEqual([]);
    expect(pickDevice([])).toBeUndefined();
  });
});

describe("isUnsupportedBrowser", () => {
  const desktop = { userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/130", hasDisplayCapture: true };

  it("компьютер с показом экрана подходит", () => {
    expect(isUnsupportedBrowser(desktop)).toBe(false);
  });

  it("без getDisplayMedia нужен компьютер", () => {
    expect(isUnsupportedBrowser({ ...desktop, hasDisplayCapture: false })).toBe(true);
  });

  it("мобильный браузер не подходит, даже если API есть", () => {
    const mobile = { userAgent: "Mozilla/5.0 (Linux; Android 14) Mobile Safari", hasDisplayCapture: true };
    expect(isUnsupportedBrowser(mobile)).toBe(true);
  });

  it("если экран не нужен, ограничений нет", () => {
    expect(isUnsupportedBrowser({ userAgent: "iPhone", hasDisplayCapture: false }, false)).toBe(false);
  });
});

describe("selectRespondentView", () => {
  const all = [live("camera"), live("microphone"), live("screen")];

  it("planned — ждём исследователя", () => {
    expect(selectRespondentView("planned", [])).toBe("waiting_researcher");
  });

  it("waiting: пока не все источники live — мастер, потом «всё готово»", () => {
    expect(selectRespondentView("waiting", [live("camera"), lost("screen")])).toBe("wizard");
    expect(selectRespondentView("waiting", [absent("screen")])).toBe("wizard");
    expect(selectRespondentView("waiting", all)).toBe("ready");
  });

  it("running, paused и finished определяются статусом", () => {
    expect(selectRespondentView("running", all)).toBe("running");
    expect(selectRespondentView("paused", [lost("screen")])).toBe("paused");
    expect(selectRespondentView("finished", all)).toBe("finished");
  });
});

describe("sourcesToRestore", () => {
  it("возвращает только не live источники", () => {
    const sources = [live("camera"), lost("screen"), absent("microphone")];
    expect(sourcesToRestore(sources).map((s) => s.source)).toEqual(["screen", "microphone"]);
  });
});

describe("activeStepIndex", () => {
  it("текущий шаг — первый источник, который сервер ещё не видит", () => {
    expect(activeStepIndex(["absent", "absent", "absent"])).toBe(0);
    expect(activeStepIndex(["live", "absent", "absent"])).toBe(1);
    expect(activeStepIndex(["live", "live", "lost"])).toBe(2);
  });

  it("если сервер видит всё — активного шага нет", () => {
    expect(activeStepIndex(["live", "live", "live"])).toBe(-1);
    expect(activeStepIndex([])).toBe(-1);
  });

  it("пропущенный раньше источник остаётся активным, даже если следующий уже включён", () => {
    expect(activeStepIndex(["absent", "live", "absent"])).toBe(0);
  });
});
