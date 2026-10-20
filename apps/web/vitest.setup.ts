import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import { client } from "@/api/generated/client.gen";

afterEach(() => {
  cleanup();
});

// В Node Request не понимает относительные URL (в браузере они разрешаются сами).
client.setConfig({ baseUrl: "http://localhost" });

// jsdom не знает ResizeObserver, а Radix (радиокнопки, меню) его использует
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
