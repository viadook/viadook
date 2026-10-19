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

  await expect(page.getByRole("heading", { name: "Интервью" })).toBeVisible();
  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page).toHaveURL(/\/login$/);
});
