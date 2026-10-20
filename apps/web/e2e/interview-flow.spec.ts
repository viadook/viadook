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

/** Снимки шагов для ручной проверки: включаются переменной E2E_SHOTS=<папка>; светлая и тёмная темы. */
async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.screenshot({ path: `${dir}/${name}.png` });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${dir}/${name}-dark.png` });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

/** Комната занимает экран целиком: страница не прокручивается. */
async function expectNoPageScroll(page: Page) {
  const overflow = await page.evaluate(() => ({
    y: document.documentElement.scrollHeight - window.innerHeight,
    x: document.documentElement.scrollWidth - window.innerWidth,
  }));
  expect(overflow.y).toBeLessThanOrEqual(0);
  expect(overflow.x).toBeLessThanOrEqual(0);
}

const ENABLE_BUTTON = {
  camera: "Включить камеру",
  microphone: "Включить микрофон",
  screen: "Показать экран",
} as const;

async function newPage(browser: Browser, baseURL: string) {
  const context = await browser.newContext({ baseURL, permissions: ["camera", "microphone"] });
  return { context, page: await context.newPage() };
}

test("интервью целиком: комната, мастер респондента, метки, пауза, продолжение, завершение", async ({
  browser,
}, testInfo) => {
  test.skip(!email || !password, "E2E_EMAIL / E2E_PASSWORD не заданы");
  test.setTimeout(150_000);
  const baseURL = String(testInfo.project.use.baseURL);

  const interviewer = await newPage(browser, baseURL);
  const respondent = await newPage(browser, baseURL);
  await interviewer.page.setViewportSize({ width: 1440, height: 900 });
  await respondent.page.setViewportSize({ width: 1100, height: 800 });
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

    // Проверка: по одному шагу, «Включено» только после подтверждения сервером.
    await expect(guest.getByText("Шаг 1 из 3: Включите камеру")).toBeVisible();
    await expect(guest.getByRole("button", { name: ENABLE_BUTTON.camera })).toBeEnabled();
    await shot(guest, "02-respondent-check");
    for (const source of ["camera", "microphone", "screen"] as const) {
      const card = guest.getByTestId(`source-card-${source}`);
      await card.getByRole("button", { name: ENABLE_BUTTON[source] }).click();
      await expect(card).toHaveAttribute("data-state", "live", { timeout: 20_000 });
      await expect(card.getByText("Включено")).toBeVisible();
    }
    await expect(guest.getByRole("heading", { name: "Всё готово" })).toBeVisible();
    await shot(guest, "03-respondent-ready");

    // Интервьюер видит источники и свою камеру в карточке подготовки, затем запускает интервью.
    for (const source of ["camera", "microphone", "screen"]) {
      await expect(room.getByTestId(`source-chip-${source}`)).toHaveAttribute("data-state", "live");
    }
    await expect(room.getByTestId("prep-ready")).toHaveText("Всё готово — можно начинать");
    await expect(room.getByTestId("prep-card").locator("video").first()).toBeVisible();
    await expectNoPageScroll(room);
    await shot(room, "04-room-before-start");
    await room.getByRole("button", { name: "Начать интервью" }).click();
    await expect(room.getByTestId("recording-indicator")).toBeVisible();
    await expect(guest.getByRole("heading", { name: "Идёт интервью" })).toBeVisible();
    await expect(room.getByTestId("tile-main").locator("video")).toBeVisible();
    // Респондент видит интервьюера: его камера идёт крупно (в комнате она включается сама)
    await expect(guest.getByTestId("interviewer-video")).toHaveAttribute("data-live", "true", {
      timeout: 20_000,
    });
    await shot(guest, "07-respondent-running");

    // Метки: быстрая метка, интервал по этапу, клавиша M.
    const feedTab = room.getByRole("tab", { name: "Лента" });
    const marksTab = room.getByRole("tab", { name: "Сценарий" });
    await room.getByLabel("Название").fill("Метка e2e");
    await room.getByRole("button", { name: "Добавить", exact: true }).click();
    await feedTab.click();
    await expect(room.getByTestId("feed-mark").filter({ hasText: "Метка e2e" })).toBeVisible();
    await marksTab.click();
    const firstStage = room.locator('[data-testid^="stage-"]').first();
    await firstStage.getByRole("button", { name: "Запустить этап" }).click();
    await expect(firstStage).toHaveAttribute("data-open", "true");
    await expect(firstStage.getByTestId("interval-running")).toBeVisible();
    await firstStage.getByRole("button", { name: "Остановить этап" }).click();
    await expect(firstStage.getByRole("button", { name: "Запустить этап" })).toBeEnabled();

    // M в поле ввода не ставит метку; вне поля — ставит и сразу открывает комментарий.
    await room.getByLabel("Название").pressSequentially("m");
    await expect(room.getByTestId("just-marked")).toHaveCount(0);
    await room.getByLabel("Название").clear();
    await room.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await room.keyboard.press("m");
    const justMarked = room.getByTestId("just-marked");
    await expect(justMarked).toBeVisible();
    await expect(justMarked.getByLabel("Комментарий к метке")).toBeFocused();
    await room.keyboard.type("Комментарий с клавиши");
    await room.keyboard.press("Enter");
    await expect(justMarked).toHaveCount(0);
    await feedTab.click();
    await expect(room.getByTestId("feed-mark").filter({ hasText: "Комментарий с клавиши" })).toBeVisible();
    await shot(room, "05-room-running");
    await marksTab.click();

    // Этапы идут по сценарию: «Дальше» запускает первый подэтап (его группа идёт вместе с ним),
    // комментарий привязывается к текущему этапу, следующая группа закрывает прежнюю.
    await room.getByTestId("next-stage").click();
    await expect(room.getByTestId("current-stage-path")).toHaveText("Введение → Знакомство");
    await room.getByRole("textbox", { name: "Комментарий", exact: true }).fill("Комментарий к этапу");
    await room.getByRole("button", { name: "Добавить", exact: true }).click();
    await feedTab.click();
    await expect(room.getByTestId("feed-mark").filter({ hasText: "Комментарий к этапу" })).toBeVisible();
    await marksTab.click();
    await shot(room, "05b-room-stage");
    await room.getByTestId("next-stage").click();
    await expect(room.getByTestId("current-stage-path")).toHaveText("Задачи");
    await expect(room.locator('[data-open="true"]')).toHaveCount(1);
    await room.locator('[data-open="true"]').getByRole("button", { name: "Остановить этап" }).click();
    await expect(room.locator('[data-open="true"]')).toHaveCount(0);

    // Респондент останавливает показ экрана — пауза у обоих.
    await stopScreenShare(guest);
    await expect(room.getByTestId("pause-banner")).toContainText("остановил показ экрана", {
      timeout: 20_000,
    });
    await expect(guest.getByTestId("pause-banner")).toContainText("Вы остановили показ экрана");
    await shot(room, "06-room-paused");
    await shot(guest, "08-respondent-paused");

    // Метки на паузе доступны; пауза с причиной видна в ленте.
    await room.getByLabel("Название").fill("Метка на паузе");
    await room.getByRole("button", { name: "Добавить", exact: true }).click();
    await feedTab.click();
    await expect(room.getByTestId("feed-mark").filter({ hasText: "Метка на паузе" })).toBeVisible();
    await expect(room.getByTestId("feed-pause")).toContainText("остановил показ экрана");
    await marksTab.click();

    // Включить снова — интервью продолжается.
    await guest.getByRole("button", { name: "Включить снова: Экран" }).click();
    await expect(room.getByTestId("pause-banner")).toBeHidden({ timeout: 20_000 });
    await expect(guest.getByRole("heading", { name: "Идёт интервью" })).toBeVisible();

    // Меньший экран: ничего не обрезается, страница не прокручивается, панель меток работает.
    await room.setViewportSize({ width: 1024, height: 768 });
    await expectNoPageScroll(room);
    await expect(room.getByRole("button", { name: "Завершить интервью" })).toBeVisible();
    await expect(room.getByLabel("Название")).toBeVisible();
    await shot(room, "09-room-1024");
    await room.setViewportSize({ width: 1440, height: 900 });

    // Завершение.
    await room.getByRole("button", { name: "Завершить интервью" }).click();
    await room.getByRole("dialog").getByRole("button", { name: "Завершить" }).click();
    await expect(room).toHaveURL(new RegExp(`/interviews/${id}/results$`));
    await expect(guest.getByText("Спасибо, интервью завершено")).toBeVisible({ timeout: 10_000 });
    await shot(guest, "10-respondent-thanks");
  } finally {
    await interviewer.context.close();
    await respondent.context.close();
  }
});
