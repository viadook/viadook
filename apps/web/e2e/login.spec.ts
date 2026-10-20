import { expect, test } from "@playwright/test";

// Нужны запущенные API и веб-приложение (E2E_BASE_URL) и пользователь из сида.
const email = process.env.E2E_EMAIL ?? "researcher@demo.local";
const password = process.env.E2E_PASSWORD ?? "demo-password-1";

test("вход и выход", async ({ page }) => {
  test.skip(!email || !password, "E2E_EMAIL / E2E_PASSWORD не заданы");

  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel("Почта").fill(email ?? "");
  await page.getByLabel("Пароль").fill(password ?? "");
  await page.getByRole("button", { name: "Войти" }).click();

  // После входа — список интервью с вкладками и главным действием
  await expect(page.getByRole("heading", { name: "Интервью", level: 1 })).toBeVisible();
  await expect(page.getByRole("tab", { name: /Запланированы/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Создать интервью" })).toBeVisible();

  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test("неверный пароль: сообщение по коду ошибки", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Почта").fill(email ?? "");
  await page.getByLabel("Пароль").fill("wrong-password-1");
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByText("Неверная почта или пароль")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
});

test("тема: всегда светлая по умолчанию, тёмная включается вручную и запоминается", async ({
  browser,
}, testInfo) => {
  // Даже если в системе включена тёмная тема, сайт открывается светлым
  const context = await browser.newContext({
    baseURL: String(testInfo.project.use.baseURL),
    colorScheme: "dark",
  });
  try {
    const page = await context.newPage();
    await page.goto("/login");
    const html = page.locator("html");
    await expect(html).not.toHaveClass(/dark/);

    await page.getByRole("button", { name: "Включить тёмную тему" }).click();
    await expect(html).toHaveClass(/dark/);
    await page.reload();
    await expect(html).toHaveClass(/dark/);

    await page.getByRole("button", { name: "Включить светлую тему" }).click();
    await expect(html).not.toHaveClass(/dark/);
  } finally {
    await context.close();
  }
});
