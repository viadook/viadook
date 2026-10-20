import { type APIRequestContext, expect, test } from "@playwright/test";

// Страница респондента без запуска комнаты: ошибки ссылки, мобильный браузер, ожидание, замена сессии.
// Нужны запущенные API и веб-приложение (E2E_BASE_URL) и пользователь из сида.
const email = process.env.E2E_EMAIL ?? "researcher@demo.local";
const password = process.env.E2E_PASSWORD ?? "demo-password-1";

async function issueLink(request: APIRequestContext, origin: string) {
  const headers = { Origin: origin };
  const login = await request.post("/api/v1/auth/login", { data: { email, password }, headers });
  expect(login.ok()).toBeTruthy();
  const csrf = { ...headers, "X-CSRF-Token": (await login.json()).csrf_token as string };
  const projects = await (await request.get("/api/v1/projects")).json();
  const created = await request.post("/api/v1/interviews", {
    headers: csrf,
    data: {
      project_id: projects.items[0].id,
      title: `E2E link ${Date.now()}`,
      device_profile_key: "computer",
    },
  });
  expect(created.ok()).toBeTruthy();
  const interview = await created.json();
  const link = await request.post(`/api/v1/interviews/${interview.id}/respondent-link`, { headers: csrf });
  expect(link.ok()).toBeTruthy();
  return (await link.json()).token as string;
}

test("неизвестная ссылка — понятный экран", async ({ page }) => {
  await page.goto("/r/this-token-does-not-exist");
  await expect(page.getByRole("heading", { name: "Ссылка недействительна" })).toBeVisible();
});

test("телефон: нужен компьютер, согласия не просим", async ({ browser }, testInfo) => {
  test.skip(!email || !password, "E2E_EMAIL / E2E_PASSWORD не заданы");
  const baseURL = String(testInfo.project.use.baseURL);
  const admin = await browser.newContext({ baseURL });
  const token = await issueLink(admin.request, baseURL);
  const phone = await browser.newContext({
    baseURL,
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36",
  });
  try {
    const page = await phone.newPage();
    await page.goto(`/r/${token}`);
    await expect(page.getByRole("heading", { name: "Нужен компьютер" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Продолжить" })).toHaveCount(0);
  } finally {
    await phone.close();
    await admin.close();
  }
});

test("комната не открыта: ждём исследователя; вторая вкладка заменяет первую", async ({
  browser,
}, testInfo) => {
  test.skip(!email || !password, "E2E_EMAIL / E2E_PASSWORD не заданы");
  const baseURL = String(testInfo.project.use.baseURL);
  const admin = await browser.newContext({ baseURL });
  const token = await issueLink(admin.request, baseURL);
  const first = await browser.newContext({ baseURL });
  const second = await browser.newContext({ baseURL });
  try {
    const firstPage = await first.newPage();
    await firstPage.goto(`/r/${token}`);
    await firstPage.getByLabel("Согласен на запись видео, звука и экрана").click();
    await firstPage.getByRole("button", { name: "Продолжить" }).click();
    await expect(firstPage.getByRole("heading", { name: "Ждём исследователя" })).toBeVisible();

    const secondPage = await second.newPage();
    await secondPage.goto(`/r/${token}`);
    await secondPage.getByLabel("Согласен на запись видео, звука и экрана").click();
    await secondPage.getByRole("button", { name: "Продолжить" }).click();
    await expect(secondPage.getByRole("heading", { name: "Ждём исследователя" })).toBeVisible();

    await expect(firstPage.getByRole("heading", { name: "Эта страница заменена новой" })).toBeVisible();
  } finally {
    await first.close();
    await second.close();
    await admin.close();
  }
});

test("узкий экран 360 px: согласие помещается без горизонтальной прокрутки", async ({
  browser,
}, testInfo) => {
  test.skip(!email || !password, "E2E_EMAIL / E2E_PASSWORD не заданы");
  const baseURL = String(testInfo.project.use.baseURL);
  const admin = await browser.newContext({ baseURL });
  const token = await issueLink(admin.request, baseURL);
  const narrow = await browser.newContext({ baseURL, viewport: { width: 360, height: 740 } });
  try {
    const page = await narrow.newPage();
    await page.goto(`/r/${token}`);
    await expect(page.getByRole("heading", { name: "Согласие на запись" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Продолжить" })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const dir = process.env.E2E_SHOTS;
    if (dir) await page.screenshot({ path: `${dir}/12-respondent-360.png`, fullPage: true });
  } finally {
    await narrow.close();
    await admin.close();
  }
});
