import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";

// Нужны запущенные API (с настоящим LiveKit) и веб-приложение (E2E_BASE_URL) и пользователь из сида.
// Chrome с фейковыми устройствами задан в playwright.config.ts (PW_CHANNEL=chrome, если браузеры Playwright не скачаны).
// Разрешение на камеру/микрофон и «выбор экрана» подтверждает флаг --use-fake-ui-for-media-stream.
const email = process.env.E2E_EMAIL ?? "researcher@demo.local";
const password = process.env.E2E_PASSWORD ?? "demo-password-1";

declare global {
  interface Window {
    __screenTracks: MediaStreamTrack[];
  }
}

/**
 * Запоминает дорожки, которые отдал настоящий getDisplayMedia, чтобы тест мог «нажать
 * Прекратить доступ» (браузер сообщает об этом событием `ended`).
 */
async function recordDisplayCapture(page: Page) {
  await page.addInitScript(() => {
    window.__screenTracks = [];
    const original = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getDisplayMedia = async (constraints) => {
      const stream = await original(constraints);
      window.__screenTracks.push(...stream.getVideoTracks());
      return stream;
    };
  });
}

async function stopScreenShare(page: Page) {
  await page.evaluate(() => {
    const track = window.__screenTracks.at(-1);
    track?.stop();
    track?.dispatchEvent(new Event("ended"));
  });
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
      title: `E2E ${Date.now()}`,
      device_profile_key: "computer",
    },
  });
  expect(created.ok()).toBeTruthy();
  const interview = await created.json();
  const patched = await request.patch(`/api/v1/interviews/${interview.id}`, {
    headers: csrf,
    data: { stages: [{ title: "Введение", children: [{ title: "Знакомство" }] }, { title: "Задачи" }] },
  });
  expect(patched.ok()).toBeTruthy();
  const link = await request.post(`/api/v1/interviews/${interview.id}/respondent-link`, { headers: csrf });
  expect(link.ok()).toBeTruthy();
  return { id: interview.id as string, linkToken: (await link.json()).token as string };
}

/** Снимки шагов для ручной проверки: включаются переменной E2E_SHOTS=<папка>. */
async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` });
}

async function newPage(browser: Browser, baseURL: string) {
  const context = await browser.newContext({ baseURL, permissions: ["camera", "microphone"] });
  return { context, page: await context.newPage() };
}

test("интервью целиком: комната, мастер респондента, метка, пауза, продолжение, завершение", async ({
  browser,
}, testInfo) => {
  test.skip(!email || !password, "E2E_EMAIL / E2E_PASSWORD не заданы");
  test.setTimeout(120_000);
  const baseURL = String(testInfo.project.use.baseURL);

  const interviewer = await newPage(browser, baseURL);
  const respondent = await newPage(browser, baseURL);
  await interviewer.page.setViewportSize({ width: 1440, height: 900 });
  await recordDisplayCapture(respondent.page);
  try {
    const { id, linkToken } = await prepareInterview(interviewer.context.request, baseURL);
    const room = interviewer.page;
    const guest = respondent.page;

    // Интервьюер открывает комнату.
    await room.goto(`/interviews/${id}/room`);
    await room.getByRole("button", { name: "Открыть комнату" }).click();
    await expect(room.getByTestId("room")).toBeVisible();

    // Респондент: согласие.
    await guest.goto(`/r/${linkToken}`);
    await expect(guest.getByRole("heading", { name: "Согласие на запись" })).toBeVisible();
    const proceed = guest.getByRole("button", { name: "Продолжить" });
    await expect(proceed).toBeDisabled();
    await shot(guest, "01-respondent-consent");
    await guest.getByLabel("Согласен на запись видео, звука и экрана").click();
    await proceed.click();

    // Мастер: три источника, «Включено» только после подтверждения сервером.
    await expect(guest.getByText("Шаг 1: Включите камеру")).toBeVisible();
    for (const source of ["camera", "microphone", "screen"]) {
      const card = guest.getByTestId(`source-card-${source}`);
      await card.getByRole("button", { name: "Включить", exact: true }).click();
      await expect(card).toHaveAttribute("data-state", "live", { timeout: 20_000 });
      await expect(card.getByText("Включено")).toBeVisible();
    }
    await expect(guest.getByText("Всё готово, ждите начала")).toBeVisible();
    await shot(guest, "02-respondent-ready");

    // Интервьюер видит потоки и запускает интервью.
    for (const source of ["camera", "microphone", "screen"]) {
      await expect(room.getByTestId(`source-chip-${source}`)).toHaveAttribute("data-state", "live");
    }
    await expect(room.locator("video").first()).toBeVisible();
    await shot(room, "03-room-before-start");
    await room.getByRole("button", { name: "Начать интервью" }).click();
    await expect(room.getByTestId("recording-indicator")).toBeVisible();
    await expect(guest.getByRole("heading", { name: "Идёт интервью" })).toBeVisible();
    await shot(guest, "06-respondent-running");

    // Метки: свободная и интервал по этапу.
    await room.getByLabel("Название").fill("Метка e2e");
    await room.getByRole("button", { name: "Добавить метку" }).click();
    await expect(room.getByTestId("feed-mark").filter({ hasText: "Метка e2e" })).toBeVisible();
    const firstStage = room.locator('[data-testid^="stage-"]').first();
    await firstStage.getByRole("button", { name: "Начать (интервал)" }).click();
    await expect(firstStage.getByRole("button", { name: "Закончить" })).toBeEnabled();
    await firstStage.getByRole("button", { name: "Закончить" }).click();
    await expect(firstStage.getByRole("button", { name: "Начать (интервал)" })).toBeEnabled();

    // Респондент останавливает показ экрана — пауза у обоих.
    await stopScreenShare(guest);
    await expect(room.getByTestId("pause-banner")).toContainText("Респондент остановил показ экрана", {
      timeout: 20_000,
    });
    await expect(guest.getByTestId("pause-banner")).toContainText("Вы остановили показ экрана");
    await expect(room.getByTestId("feed-pause")).toBeVisible();
    await shot(room, "04-room-paused");
    await shot(guest, "05-respondent-paused");

    // Метки на паузе доступны.
    await room.getByLabel("Название").fill("Метка на паузе");
    await room.getByRole("button", { name: "Добавить метку" }).click();
    await expect(room.getByTestId("feed-mark").filter({ hasText: "Метка на паузе" })).toBeVisible();

    // Включить снова — интервью продолжается.
    await guest.getByRole("button", { name: "Включить снова: Экран" }).click();
    await expect(room.getByTestId("pause-banner")).toBeHidden({ timeout: 20_000 });
    await expect(guest.getByRole("heading", { name: "Идёт интервью" })).toBeVisible();

    await shot(room, "07-room-running-after-resume");

    // Завершение.
    await room.getByRole("button", { name: "Завершить интервью" }).click();
    await room.getByRole("dialog").getByRole("button", { name: "Завершить" }).click();
    await expect(room).toHaveURL(new RegExp(`/interviews/${id}/results$`));
    await expect(guest.getByText("Спасибо, интервью завершено")).toBeVisible({ timeout: 10_000 });
  } finally {
    await interviewer.context.close();
    await respondent.context.close();
  }
});
