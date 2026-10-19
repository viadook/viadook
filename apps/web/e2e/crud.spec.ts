import { expect, type Page, test } from "@playwright/test";

// Нужны запущенные API и веб-приложение (E2E_BASE_URL) и демо-пользователи из сида.
const password = process.env.E2E_PASSWORD ?? "demo-password-1";
const adminEmail = process.env.E2E_ADMIN_EMAIL ?? "admin@demo.local";
const researcherEmail = process.env.E2E_RESEARCHER_EMAIL ?? "researcher@demo.local";

async function login(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Почта").fill(email);
  await page.getByLabel("Пароль").fill(password);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByRole("heading", { name: "Интервью", level: 1 })).toBeVisible();
}

test("клиент → проект с шаблоном → интервью → ссылка респондента", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const clientName = `E2E клиент ${suffix}`;
  const projectName = `E2E проект ${suffix}`;
  const interviewTitle = `E2E интервью ${suffix}`;

  await login(page, researcherEmail);

  // Клиент
  await page.getByRole("link", { name: "Клиенты" }).click();
  await page.getByRole("button", { name: "Создать клиента" }).first().click();
  const clientDialog = page.getByRole("dialog");
  await clientDialog.getByLabel("Название").fill(clientName);
  await clientDialog.getByRole("button", { name: "Создать", exact: true }).click();
  await page.getByRole("link", { name: clientName }).click();
  await expect(page.getByRole("heading", { name: clientName, level: 1 })).toBeVisible();

  // Проект: после создания открывается его страница
  await page.getByRole("button", { name: "Создать проект" }).first().click();
  const projectDialog = page.getByRole("dialog");
  await projectDialog.getByLabel("Название").fill(projectName);
  await projectDialog.getByRole("button", { name: "Создать", exact: true }).click();
  await expect(page.getByRole("heading", { name: projectName, level: 1 })).toBeVisible();

  // Шаблон сценария: этап и подэтап
  await page.getByRole("button", { name: "Добавить этап" }).click();
  await page.getByLabel("Название этапа 1", { exact: true }).fill("Введение");
  await page.getByRole("button", { name: "Добавить подэтап к этапу 1" }).click();
  await page.getByLabel("Название подэтапа 1.1", { exact: true }).fill("Знакомство");
  await page.getByRole("button", { name: "Сохранить шаблон" }).click();
  await expect(page.getByText("Шаблон сохранён")).toBeVisible();

  // Интервью с предвыбранным проектом; сценарий копируется из шаблона
  await page.getByRole("link", { name: "Создать интервью" }).click();
  await expect(page.getByRole("combobox", { name: "Проект" })).toContainText(projectName);
  await page.getByLabel("Название интервью").fill(interviewTitle);
  await page.getByRole("button", { name: "Создать интервью" }).click();
  await expect(page.getByRole("heading", { name: interviewTitle, level: 1 })).toBeVisible();
  await expect(page.getByLabel("Название этапа 1", { exact: true })).toHaveValue("Введение");
  await expect(page.getByLabel("Название подэтапа 1.1", { exact: true })).toHaveValue("Знакомство");

  // Ссылка для респондента: URL виден сразу после выпуска и только один раз
  await page.getByRole("button", { name: "Выпустить ссылку" }).click();
  await expect(page.getByLabel("Ссылка для респондента", { exact: true })).toHaveValue(/\/r\/.+/);
  await expect(page.getByRole("button", { name: "Копировать" })).toBeVisible();
  await page.reload();
  await expect(page.getByText("Ссылка выпущена")).toBeVisible();
  await expect(page.getByLabel("Ссылка для респондента", { exact: true })).toHaveCount(0);

  // Интервью видно в списке
  await page.getByRole("link", { name: "Интервью", exact: true }).click();
  await expect(page.getByRole("link", { name: interviewTitle })).toBeVisible();
});

test("права: исследователь не видит архив и «Участники», администратор видит", async ({ page }) => {
  await login(page, researcherEmail);
  await expect(page.getByRole("link", { name: "Участники" })).toHaveCount(0);
  await page.goto("/clients");
  await expect(page.getByRole("heading", { name: "Клиенты", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Демо-клиент" })).toBeVisible();
  await expect(page.getByRole("button", { name: "В архив" })).toHaveCount(0);
  await expect(page.getByLabel("Показать архивные")).toHaveCount(0);
  await page.getByRole("button", { name: "Выйти" }).click();

  await login(page, adminEmail);
  await expect(page.getByRole("link", { name: "Участники" })).toBeVisible();
  await page.goto("/clients");
  await expect(page.getByRole("button", { name: "В архив" }).first()).toBeVisible();
  await expect(page.getByLabel("Показать архивные")).toBeVisible();
  await page.getByRole("link", { name: "Участники" }).click();
  await expect(page.getByRole("heading", { name: "Участники", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Приглашения", level: 2 })).toBeVisible();
});
