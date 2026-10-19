import { expect, test } from "@playwright/test";

// Нужны запущенные API и веб-приложение (E2E_BASE_URL), демо-пользователь и готовое завершённое интервью
// с записями (создаётся скриптами apps/api/scripts/livekit_flow.py и sync_test.py).
const password = process.env.E2E_PASSWORD ?? "demo-password-1";
const researcherEmail = process.env.E2E_RESEARCHER_EMAIL ?? "researcher@demo.local";

type ResultsDto = {
  track_file_count: number;
  total_download_count: number;
  files: { id: string; kind: string; available: boolean }[];
};

test("результаты готового интервью: файлы, скачивание, воспроизведение", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Почта").fill(researcherEmail);
  await page.getByLabel("Пароль").fill(password);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByRole("heading", { name: "Интервью", level: 1 })).toBeVisible();

  // Ищем завершённое интервью, у которого есть видео
  const list = await page.request.get("/api/v1/interviews?status=finished&limit=50");
  expect(list.ok()).toBe(true);
  const items = ((await list.json()) as { items: { id: string }[] }).items;
  let found: { id: string; results: ResultsDto } | null = null;
  for (const item of items) {
    const response = await page.request.get(`/api/v1/interviews/${item.id}/results`);
    const results = (await response.json()) as ResultsDto;
    if (results.files.some((file) => file.kind === "video" && file.available)) {
      found = { id: item.id, results };
      break;
    }
  }
  test.skip(found === null, "нет завершённого интервью с видеозаписью");
  if (!found) return;
  const { id, results } = found;

  await page.goto(`/interviews/${id}/results`);
  await expect(page.getByTestId("files-summary")).toHaveText(
    `Файлов дорожек: ${results.track_file_count}, плюс manifest.json и marks.csv — всего ${results.total_download_count}`,
  );
  await expect(page.getByTestId("file-row")).toHaveCount(results.files.length);

  // Ссылки скачивания: manifest.json и marks.csv отдаются, у каждого доступного файла есть ссылка
  for (const name of ["manifest.json", "marks.csv"]) {
    const href = await page.getByRole("link", { name }).getAttribute("href");
    expect(href).toBe(`/api/v1/interviews/${id}/${name}`);
    const response = await page.request.get(href ?? "");
    expect(response.status()).toBe(200);
  }
  await expect(page.getByRole("link", { name: "Скачать всё (ZIP)" })).toHaveAttribute(
    "href",
    `/api/v1/interviews/${id}/archive.zip`,
  );
  const availableCount = results.files.filter((file) => file.available).length;
  await expect(page.getByRole("link", { name: /^Скачать файл:/ })).toHaveCount(availableCount);

  // Воспроизведение: время главного видео растёт
  const main = page.getByTestId("main-tile").locator("video");
  await expect(main).toBeAttached();
  await page.getByRole("button", { name: "Воспроизвести" }).click();
  await expect(page.getByRole("button", { name: "Пауза" }).first()).toBeVisible();
  await expect
    .poll(() => main.evaluate((video: HTMLVideoElement) => video.currentTime), { timeout: 20_000 })
    .toBeGreaterThan(0.5);
  await page.getByRole("button", { name: "Пауза" }).first().click();
});
