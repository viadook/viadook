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
  await page.setViewportSize({ width: 1440, height: 900 });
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
  await expect(page.getByRole("heading", { name: "Результаты", level: 1 })).toBeVisible();
  // Плитки показателей: файлов дорожек и «+2» (manifest.json и marks.csv)
  const filesTile = page.getByTestId("files-summary");
  await expect(filesTile).toContainText("Файлов дорожек");
  await expect(filesTile).toContainText(String(results.track_file_count));
  await expect(filesTile).toContainText(`+${results.total_download_count - results.track_file_count}`);
  // Файлы — во вкладке справа; крупное видео, шкала и список хода интервью на экране сразу
  await page.getByRole("tab", { name: /^Файлы/ }).click();
  await expect(page.getByTestId("file-row")).toHaveCount(results.files.length);

  // Ссылки скачивания: manifest.json и marks.csv (в меню «Скачать») отдаются, у каждого доступного файла есть ссылка
  for (const name of ["manifest.json", "marks.csv"]) {
    await page.getByRole("button", { name: "Скачать", exact: true }).click();
    const href = await page.getByRole("menuitem", { name }).getAttribute("href");
    expect(href).toBe(`/api/v1/interviews/${id}/${name}`);
    const response = await page.request.get(href ?? "");
    expect(response.status()).toBe(200);
    await page.keyboard.press("Escape");
  }
  await expect(page.getByRole("link", { name: "Скачать всё (ZIP)" })).toHaveAttribute(
    "href",
    `/api/v1/interviews/${id}/archive.zip`,
  );
  const availableCount = results.files.filter((file) => file.available).length;
  await expect(page.getByRole("link", { name: /^Скачать файл:/ })).toHaveCount(availableCount);

  // Звук: по умолчанию слышно все голоса сразу, каждый можно выключить отдельно
  const voices = page.getByRole("group", { name: "Какие голоса слышно" }).getByRole("button");
  const voiceCount = await voices.count();
  expect(voiceCount).toBeGreaterThan(0);
  for (let i = 0; i < voiceCount; i += 1) await expect(voices.nth(i)).toHaveAttribute("aria-pressed", "true");
  if (voiceCount > 1) {
    await voices.first().click();
    await expect(voices.first()).toHaveAttribute("aria-pressed", "false");
    await expect(voices.nth(1)).toHaveAttribute("aria-pressed", "true");
    await voices.first().click();
  }

  // Воспроизведение: время главного видео растёт
  const main = page.getByTestId("main-tile").locator("video");
  await expect(main).toBeAttached();
  await page.getByRole("button", { name: "Воспроизвести" }).click();
  await expect(page.getByRole("button", { name: "Пауза" }).first()).toBeVisible();
  await expect
    .poll(() => main.evaluate((video: HTMLVideoElement) => video.currentTime), { timeout: 20_000 })
    .toBeGreaterThan(0.5);
  await page.getByRole("button", { name: "Пауза" }).first().click();

  // Полоса времени: клик по ней перематывает плеер
  const strip = page.getByTestId("marks-timeline");
  await strip.scrollIntoViewIfNeeded();
  const box = await strip.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;
  expect(box.height).toBeGreaterThanOrEqual(52);
  await page.mouse.click(box.x + box.width * 0.9, box.y + box.height * 0.8);
  const shown = await page.getByTestId("player-time").textContent();
  expect(shown?.split(" / ")[0]).not.toBe("00:00");

  const dir = process.env.E2E_SHOTS;
  if (dir) {
    await page.evaluate(() => window.scrollTo(0, 0));
    for (const scheme of ["light", "dark"] as const) {
      await page.evaluate(
        (dark) => document.documentElement.classList.toggle("dark", dark),
        scheme === "dark",
      );
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${dir}/11-results-${scheme}.png`, fullPage: true });
    }
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  }
});
