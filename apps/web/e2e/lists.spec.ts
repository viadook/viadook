import { expect, type Page, test } from "@playwright/test";

// Нужны запущенные API и веб-приложение (E2E_BASE_URL) и демо-пользователь из сида.
const password = process.env.E2E_PASSWORD ?? "demo-password-1";
const email = process.env.E2E_RESEARCHER_EMAIL ?? "researcher@demo.local";

type Summary = { active: number; planned: number; finished: number };

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Почта").fill(email);
  await page.getByLabel("Пароль").fill(password);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByRole("heading", { name: "Интервью", level: 1 })).toBeVisible();
}

/** Число в подписи вкладки: «Запланированы 9» → 9. */
async function tabCount(page: Page, name: RegExp) {
  const text = (await page.getByRole("tab", { name }).textContent()) ?? "";
  return Number(text.replace(/\D+/g, ""));
}

test("вкладки со счётчиками и поиск находят созданное интервью", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const clientName = `Список клиент ${suffix}`;
  const projectName = `Список проект ${suffix}`;
  const title = `Список интервью ${suffix}`;

  await login(page);

  // Данные создаём через API с токеном текущей сессии
  const me = (await (await page.request.get("/api/v1/auth/me")).json()) as { csrf_token: string };
  const headers = { Origin: new URL(page.url()).origin, "X-CSRF-Token": me.csrf_token };
  const before = (await (await page.request.get("/api/v1/interviews/summary")).json()) as Summary;
  const post = async (url: string, data: object) => {
    const response = await page.request.post(url, { headers, data });
    expect(response.ok()).toBe(true);
    return (await response.json()) as { id: string };
  };
  const client = await post("/api/v1/clients", { name: clientName });
  const project = await post("/api/v1/projects", { client_id: client.id, name: projectName });
  const interview = await post("/api/v1/interviews", {
    project_id: project.id,
    title,
    device_profile_key: "computer",
  });

  // Счётчик «Запланированы» вырос; параллельные тесты могли добавить свои, поэтому «не меньше»
  await page.goto("/");
  await expect(page.getByRole("tab", { name: /Запланированы/ })).toBeVisible();
  await expect.poll(() => tabCount(page, /Запланированы/)).toBeGreaterThanOrEqual(before.planned + 1);

  // Поиск по названию интервью на вкладке «Запланированы»
  await page.getByRole("tab", { name: /Запланированы/ }).click();
  const search = page.getByRole("searchbox", { name: "Поиск интервью" });
  await search.fill(suffix);
  const row = page.getByRole("row", { name: new RegExp(title) });
  await expect(row).toBeVisible();
  await expect(row).toContainText(`${clientName} / ${projectName}`);
  await expect(page.getByRole("row")).toHaveCount(2); // шапка и одна строка

  // На вкладке «Завершены» его нет, на «Все» — есть; поиск сохраняется между вкладками
  await page.getByRole("tab", { name: /Завершены/ }).click();
  await expect(page.getByText("По этому запросу интервью не найдены.")).toBeVisible();
  await page.getByRole("tab", { name: /Все/ }).click();
  await expect(row).toBeVisible();

  // Поиск по названию клиента и проекта
  await search.fill(clientName);
  await expect(row).toBeVisible();
  await search.fill(projectName);
  await expect(row).toBeVisible();

  // Фильтр по клиенту
  await search.fill("");
  await page.getByRole("combobox", { name: "Клиент" }).click();
  await page.getByRole("option", { name: clientName }).click();
  await expect(row).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(2);

  // Щелчок по строке открывает карточку интервью
  await row.getByText(`${clientName} / ${projectName}`).click();
  await expect(page).toHaveURL(new RegExp(`/interviews/${interview.id}$`));
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
});
