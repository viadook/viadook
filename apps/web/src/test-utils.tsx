import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { vi } from "vitest";
import type { InterviewItem, MeOut } from "@/api/generated/types.gen";
import { makeQueryClient } from "@/lib/query-client";
import messages from "../messages/ru.json";

export function json(body: unknown, status = 200, type = "application/json") {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": type } });
}

/** Рендер с переводами и клиентом запросов — как в приложении. */
export function renderWithProviders(ui: ReactElement) {
  return render(
    <NextIntlClientProvider locale="ru" messages={messages}>
      <QueryClientProvider client={makeQueryClient()}>{ui}</QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

export function me(role: MeOut["role"] = "researcher"): MeOut {
  return {
    user: { id: "u-me", email: "me@demo.local", display_name: "Я" },
    workspace: { id: "w1", name: "Демо" },
    role,
    csrf_token: "t",
  } as MeOut;
}

export function interviewItem(overrides: Partial<InterviewItem> = {}): InterviewItem {
  return {
    id: "i1",
    title: "Тестовое интервью",
    status: "planned",
    client: { id: "c1", name: "Клиент" },
    project: { id: "p1", name: "Проект" },
    device_profile_key: "computer",
    lead: null,
    created_at: "2026-10-20T10:00:00Z",
    opened_at: null,
    started_at: null,
    ended_at: null,
    archived_at: null,
    ...overrides,
  };
}

/** Подменяет `fetch`: `routes` получает `Request` и возвращает ответ или `undefined` (тогда 404). */
export function stubFetch(routes: (request: Request, url: URL) => Response | undefined) {
  const fetchMock = vi.fn(async (request: Request) => {
    const url = new URL(request.url);
    return routes(request, url) ?? json({ code: "not_found" }, 404, "application/problem+json");
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
