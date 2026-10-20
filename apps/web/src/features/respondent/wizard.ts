import type { InterviewStatus, RespondentDeviceOut, Source, SourceOut } from "@/api/generated/types.gen";

export interface WizardStep {
  /** Номер шага с единицы. */
  number: number;
  source: Source;
}

/** Устройство респондента: компьютер, если он есть в профиле, иначе первое по списку. */
export function pickDevice(devices: RespondentDeviceOut[]): RespondentDeviceOut | undefined {
  return devices.find((d) => d.device === "computer") ?? devices[0];
}

/** Шаги мастера проверки строятся из источников профиля (по порядку из ответа сервера, без повторов). */
export function wizardSteps(devices: RespondentDeviceOut[]): WizardStep[] {
  const device = pickDevice(devices);
  if (!device) return [];
  const unique = device.sources.filter((source, index) => device.sources.indexOf(source) === index);
  return unique.map((source, index) => ({ number: index + 1, source }));
}

export interface BrowserEnvironment {
  userAgent: string;
  hasDisplayCapture: boolean;
}

const MOBILE_UA = /Android|iPhone|iPad|iPod|Mobile/i;

/** Нужен компьютер: нет показа экрана или это мобильный браузер (как и проверка на сервере). */
export function isUnsupportedBrowser(env: BrowserEnvironment, needsScreen = true): boolean {
  if (!needsScreen) return false;
  return !env.hasDisplayCapture || MOBILE_UA.test(env.userAgent);
}

export function readBrowserEnvironment(): BrowserEnvironment {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  return {
    userAgent: nav?.userAgent ?? "",
    hasDisplayCapture: typeof nav?.mediaDevices?.getDisplayMedia === "function",
  };
}

export type RespondentView = "waiting_researcher" | "wizard" | "ready" | "running" | "paused" | "finished";

/** Какой экран показывать по серверному состоянию. «Включено» берём только из `sources[].state`. */
export function selectRespondentView(status: InterviewStatus, sources: SourceOut[]): RespondentView {
  switch (status) {
    case "finished":
      return "finished";
    case "paused":
      return "paused";
    case "running":
      return "running";
    case "planned":
      return "waiting_researcher";
    case "waiting":
      return sources.length > 0 && sources.every((s) => s.state === "live") ? "ready" : "wizard";
  }
}

/** Состояние одного источника по данным сервера; отсутствие записи = `absent`. */
export function sourceStateOf(sources: SourceOut[], source: Source): SourceOut {
  return sources.find((s) => s.source === source) ?? { device: "", source, state: "absent", reason: null };
}

/** Источники, которые сейчас не live, — для кнопок «Включить снова». */
export function sourcesToRestore(sources: SourceOut[]): SourceOut[] {
  return sources.filter((s) => s.state !== "live");
}

/** Номер (с нуля) текущего шага проверки: первый источник, который сервер ещё не видит; `-1`, если все включены. */
export function activeStepIndex(states: SourceOut["state"][]): number {
  return states.findIndex((state) => state !== "live");
}
