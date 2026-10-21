import { type APIRequestContext, type Browser, expect, test } from "@playwright/test";

// Нужны запущенные API (с настоящим LiveKit, ffmpeg в PATH), веб-приложение и пользователь из сида.
// Проверяется запись на устройствах: куски уходят на сервер, файлы появляются в результатах,
// запись микрофона совмещается со шкалой сервера по звуку (RECORDING_AND_SYNC.md).
const email = process.env.E2E_EMAIL ?? "researcher@demo.local";
const password = process.env.E2E_PASSWORD ?? "demo-password-1";

interface ResultFile {
  source: string;
  role: string;
  origin: string;
  primary: boolean;
  available: boolean;
  status: string;
  duration_ms: number | null;
  sync_method: string | null;
  sync_error_ms: number | null;
}

async function prepareInterview(request: APIRequestContext, origin: string) {
  const headers = { Origin: origin };
  const login = await request.post("/api/v1/auth/login", { data: { email, password }, headers });
  expect(login.ok()).toBeTruthy();
  const csrf = { ...headers, "X-CSRF-Token": (await login.json()).csrf_token as string };
  const projects = await (await request.get("/api/v1/projects")).json();
  const created = await request.post("/api/v1/interviews", {
    headers: csrf,
    data: {
      project_id: projects.items[0].id,
      title: `E2E local ${Date.now()}`,
      device_profile_key: "computer",
    },
  });
  expect(created.ok()).toBeTruthy();
  const interview = await created.json();
  const link = await request.post(`/api/v1/interviews/${interview.id}/respondent-link`, { headers: csrf });
  expect(link.ok()).toBeTruthy();
  return { id: interview.id as string, linkToken: (await link.json()).token as string };
}

async function newPage(browser: Browser, baseURL: string) {
  const context = await browser.newContext({ baseURL, permissions: ["camera", "microphone"] });
  return { context, page: await context.newPage() };
}

const ENABLE_BUTTON = {
  camera: "Включить камеру",
  microphone: "Включить микрофон",
  screen: "Показать экран",
} as const;

test("запись на устройствах: куски уходят на сервер, файлы совмещаются со шкалой", async ({
  browser,
}, testInfo) => {
  test.skip(!email || !password, "E2E_EMAIL / E2E_PASSWORD не заданы");
  test.setTimeout(240_000);
  const baseURL = String(testInfo.project.use.baseURL);
  const interviewer = await newPage(browser, baseURL);
  const respondent = await newPage(browser, baseURL);
  try {
    const { id, linkToken } = await prepareInterview(interviewer.context.request, baseURL);
    const room = interviewer.page;
    const guest = respondent.page;

    await room.goto(`/interviews/${id}/room`);
    await room.getByRole("button", { name: "Открыть комнату" }).click();
    await expect(room.getByTestId("room")).toBeVisible();

    await guest.goto(`/r/${linkToken}`);
    await guest.getByLabel("Согласен на запись видео, звука и экрана").click();
    await guest.getByRole("button", { name: "Продолжить" }).click();
    for (const source of ["camera", "microphone", "screen"] as const) {
      const card = guest.getByTestId(`source-card-${source}`);
      await card.getByRole("button", { name: ENABLE_BUTTON[source] }).click();
      await expect(card).toHaveAttribute("data-state", "live", { timeout: 20_000 });
    }
    await expect(room.getByTestId("prep-ready")).toHaveText("Всё готово — можно начинать");

    await room.getByRole("button", { name: "Начать интервью" }).click();
    await expect(guest.getByRole("heading", { name: "Идёт интервью" })).toBeVisible();
    // Достаточно долго, чтобы набралось несколько кусков по 4 секунды и окно для совмещения по звуку
    await guest.waitForTimeout(30_000);

    await room.getByRole("button", { name: "Завершить интервью" }).click();
    await room.getByRole("dialog").getByRole("button", { name: "Завершить" }).click();
    await expect(room).toHaveURL(new RegExp(`/interviews/${id}/results$`));
    // Респондент видит «спасибо» только после того, как запись с его устройства принята сервером
    await expect(guest.getByText("Спасибо, интервью завершено")).toBeVisible({ timeout: 90_000 });

    const request = interviewer.context.request;
    let files: ResultFile[] = [];
    await expect
      .poll(
        async () => {
          const response = await request.get(`/api/v1/interviews/${id}/results`);
          files = ((await response.json()).files ?? []) as ResultFile[];
          const local = files.filter((f) => f.origin === "client_local" && f.available);
          return ["camera", "microphone", "screen"].every((source) =>
            local.some((f) => f.role === "respondent" && f.source === source),
          );
        },
        { timeout: 60_000, intervals: [1000] },
      )
      .toBe(true);

    const localRespondent = files.filter((f) => f.origin === "client_local" && f.role === "respondent");
    for (const file of localRespondent) {
      expect(file.status).toBe("completed");
      expect(file.duration_ms ?? 0).toBeGreaterThan(20_000);
    }
    // Запись с устройства — основная там, где она покрывает интервью
    expect(localRespondent.filter((f) => f.primary).length).toBeGreaterThan(0);
    // Интервьюер тоже пишет камеру и микрофон у себя
    expect(files.some((f) => f.origin === "client_local" && f.role === "interviewer")).toBe(true);

    // Фоновая обработка находит сдвиг по звуку (интервал опроса — 10 секунд)
    await expect
      .poll(
        async () => {
          const response = await request.get(`/api/v1/interviews/${id}/results`);
          const all = ((await response.json()).files ?? []) as ResultFile[];
          return all.find(
            (f) => f.origin === "client_local" && f.role === "respondent" && f.source === "microphone",
          )?.sync_method;
        },
        { timeout: 90_000, intervals: [2000] },
      )
      .toBe("audio_xcorr");
    const response = await request.get(`/api/v1/interviews/${id}/results`);
    const mic = ((await response.json()).files as ResultFile[]).find(
      (f) => f.origin === "client_local" && f.role === "respondent" && f.source === "microphone",
    );
    expect(mic?.sync_error_ms ?? 999).toBeLessThan(20);
  } finally {
    await interviewer.context.close();
    await respondent.context.close();
  }
});
