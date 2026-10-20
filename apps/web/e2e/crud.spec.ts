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

test("клиент → проект с шаблоном → интервью → ссылка респондента (администратор)", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const clientName = `E2E клиент ${suffix}`;
  const projectName = `E2E проект ${suffix}`;
  const interviewTitle = `E2E интервью ${suffix}`;

  await login(page, adminEmail);

  // Клиент: после создания он появляется в списке со счётчиками
  await page.getByRole("link", { name: "Клиенты" }).click();
  await page.getByRole("button", { name: "Создать клиента" }).first().click();
  const clientDialog = page.getByRole("dialog");
  await clientDialog.getByLabel("Название").fill(clientName);
  await clientDialog.getByRole("button", { name: "Создать", exact: true }).click();
  await expect(page.getByText("Клиент создан")).toBeVisible();
  const clientRow = page.getByRole("row", { name: new RegExp(clientName) });
  await expect(clientRow).toContainText("0 проектов · 0 интервью");
  await clientRow.getByRole("link", { name: clientName }).click();
  await expect(page.getByRole("heading", { name: clientName, level: 1 })).toBeVisible();

  // Проект: после создания открывается его страница
  await page.getByRole("button", { name: "Создать проект" }).first().click();
  const projectDialog = page.getByRole("dialog");
  await projectDialog.getByLabel("Название").fill(projectName);
  await projectDialog.getByRole("button", { name: "Создать", exact: true }).click();
  await expect(page.getByRole("heading", { name: projectName, level: 1 })).toBeVisible();

  // Шаблон сценария (вкладка «Сценарий»): этап и подэтап
  await page.getByRole("tab", { name: "Сценарий" }).click();
  await page.getByRole("button", { name: "Добавить этап" }).click();
  await page.getByLabel("Название этапа 1", { exact: true }).fill("Введение");
  await page.getByRole("button", { name: "Добавить подэтап к этапу 1" }).click();
  await page.getByLabel("Название подэтапа 1.1", { exact: true }).fill("Знакомство");
  await page.getByRole("button", { name: "Сохранить шаблон" }).click();
  await expect(page.getByText("Шаблон сохранён")).toBeVisible();

  // Интервью с предвыбранным проектом; сценарий копируется из шаблона
  await page.getByRole("link", { name: "Создать интервью" }).click();
  await expect(page.getByRole("combobox", { name: "Проект" })).toContainText(projectName);
  await expect(page.getByText("Сценарий скопируется из шаблона проекта: 1 этап")).toBeVisible();
  await expect(page.getByRole("radio", { name: /Компьютер/ }).first()).toBeChecked();
  await page.getByLabel("Название интервью").fill(interviewTitle);
  await page.getByRole("button", { name: "Создать интервью" }).click();
  await expect(page.getByText("Интервью создано")).toBeVisible();
  await expect(page.getByRole("heading", { name: interviewTitle, level: 1 })).toBeVisible();
  await expect(page.getByLabel("Название этапа 1", { exact: true })).toHaveValue("Введение");
  await expect(page.getByLabel("Название подэтапа 1.1", { exact: true })).toHaveValue("Знакомство");

  // «Подготовка»: ссылки ещё нет
  await expect(page.getByRole("heading", { name: "Подготовка", level: 2 })).toBeVisible();
  await expect(page.getByText("Ссылка для респондента: не выпущена")).toBeVisible();

  // Ссылка для респондента: URL виден сразу после выпуска и только один раз
  await page.getByRole("button", { name: "Выпустить ссылку" }).first().click();
  await expect(page.getByLabel("Ссылка для респондента", { exact: true })).toHaveValue(/\/r\/.+/);
  await expect(page.getByText("Ссылка показывается один раз")).toBeVisible();
  await expect(page.getByRole("button", { name: "Копировать" })).toBeVisible();
  await expect(page.getByText(/Ссылка для респондента: выпущена, действует до/)).toBeVisible();
  await page.reload();
  await expect(page.getByText("Выпущена", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Ссылка для респондента", { exact: true })).toHaveCount(0);

  // Интервью видно в списке на вкладке «Запланированы»
  await page.getByRole("link", { name: "Интервью", exact: true }).click();
  await page.getByRole("tab", { name: /Запланированы/ }).click();
  await expect(page.getByRole("link", { name: interviewTitle })).toBeVisible();
});

test("права: интервьюер не видит архив и «Администрирование», администратор видит", async ({ page }) => {
  await login(page, researcherEmail);
  await expect(page.getByRole("link", { name: "Администрирование" })).toHaveCount(0);
  // У интервьюера одна команда: «Мои проекты» сразу открывают его клиента; чужой клиент не виден вовсе
  await page.getByRole("link", { name: "Мои проекты" }).click();
  await expect(page.getByRole("heading", { name: "Демо-клиент", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Команда клиента", level: 2 })).toHaveCount(0);
  const clients = await page.request.get("/api/v1/clients");
  const names = ((await clients.json()) as { items: { name: string }[] }).items.map((c) => c.name);
  expect(names).toContain("Демо-клиент");
  expect(names).not.toContain("Школа безопасности");
  await page.getByRole("button", { name: "Выйти" }).click();

  await login(page, adminEmail);
  await expect(page.getByRole("link", { name: "Администрирование" })).toBeVisible();
  await page.goto("/clients");
  await expect(page.getByLabel("Показать архивные")).toBeVisible();
  await page.getByRole("button", { name: "Действия с клиентом «Демо-клиент»" }).click();
  await expect(page.getByRole("menuitem", { name: "В архив" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Администрирование" }).click();
  await expect(page.getByRole("heading", { name: "Администрирование", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Участники пространства", level: 2 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Приглашения", level: 2 })).toBeVisible();
  await page.goto("/clients");
  await page.getByRole("link", { name: "Демо-клиент" }).click();
  await expect(page.getByRole("heading", { name: "Команда клиента", level: 2 })).toBeVisible();
});
