import { expect, test } from "@playwright/test";

// Нужны запущенные API и веб-приложение (E2E_BASE_URL) и демо-пользователи из сида.
const password = process.env.E2E_PASSWORD ?? "demo-password-1";
const adminEmail = process.env.E2E_ADMIN_EMAIL ?? "admin@demo.local";

test("администратор создаёт интервьюера: временный пароль, смена пароля, доступ только к своему клиенту", async ({
  page,
}) => {
  const suffix = Date.now().toString(36);
  const email = `new-${suffix}@example.com`;
  const name = `Новый Интервьюер ${suffix}`;
  const newPassword = `hello-${suffix}-pass`;

  await page.goto("/login");
  await page.getByLabel("Почта").fill(adminEmail);
  await page.getByLabel("Пароль").fill(password);
  await page.getByRole("button", { name: "Войти" }).click();
  await page.getByRole("link", { name: "Администрирование" }).click();

  // Создание: имя, почта, клиент; пароль выдаёт система и показывает один раз
  await page.getByRole("button", { name: "Добавить интервьюера" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Имя").fill(name);
  await dialog.getByLabel("Почта").fill(email);
  await dialog.getByLabel("Школа безопасности").check();
  await dialog.getByRole("button", { name: "Создать аккаунт" }).click();
  const credentials = page.getByTestId("credentials");
  await expect(credentials).toBeVisible();
  await expect(credentials.getByLabel("Почта для входа")).toHaveValue(email);
  const temporary = await credentials.getByLabel("Временный пароль").inputValue();
  expect(temporary.length).toBeGreaterThanOrEqual(10);
  await page.getByRole("button", { name: "Готово" }).click();
  await expect(page.getByRole("row", { name: new RegExp(name) })).toContainText("Школа безопасности");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/13-admin.png` });
  await page.getByRole("button", { name: "Выйти" }).click();

  // Первый вход: до смены пароля ничего другого нет
  await page.getByLabel("Почта").fill(email);
  await page.getByLabel("Пароль").fill(temporary);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByRole("heading", { name: "Задайте свой пароль" })).toBeVisible();
  await page.getByLabel("Временный пароль").fill(temporary);
  await page.getByLabel("Новый пароль", { exact: true }).fill(newPassword);
  await page.getByLabel("Повторите новый пароль").fill(newPassword);
  await page.getByRole("button", { name: "Сохранить пароль" }).click();

  // Дальше обычная работа, но только в своём клиенте
  await expect(page.getByRole("link", { name: "Мои проекты" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Администрирование" })).toHaveCount(0);
  await page.getByRole("link", { name: "Мои проекты" }).click();
  await expect(page.getByRole("heading", { name: "Школа безопасности", level: 1 })).toBeVisible();
  const clients = await page.request.get("/api/v1/clients");
  const names = ((await clients.json()) as { items: { name: string }[] }).items.map((c) => c.name);
  expect(names).toEqual(["Школа безопасности"]);
});
