import { defineConfig, devices } from "@playwright/test";
import { fakeMediaArgs } from "./e2e/support/fake-media";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 2,
  reporter: "list",
  // dev-сервер компилирует страницы при первом заходе — запас по времени
  expect: { timeout: 15_000 },
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
  },
  // Продакшен-сборка быстрее dev-сервера (тот компилирует страницы при первом заходе и ломает таймауты).
  // Если сервер уже запущен на этом адресе — используется он. API должен работать отдельно (make dev / uvicorn).
  webServer: {
    command: "pnpm build && pnpm start",
    url: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    reuseExistingServer: true,
    timeout: 300_000,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // PW_CHANNEL=chrome — взять установленный Chrome, если браузеры Playwright не скачаны
        channel: process.env.PW_CHANNEL,
        launchOptions: {
          args: fakeMediaArgs(),
        },
        permissions: ["camera", "microphone"],
      },
    },
  ],
});
