import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InterviewCreateForm } from "@/features/interviews/interview-create-form";
import { makeQueryClient } from "@/lib/query-client";
import messages from "../../../messages/ru.json";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));

const project = {
  id: "p1",
  client_id: "c1",
  client_name: "Клиент",
  name: "Проект",
  description: null,
  script_template: [{ title: "Введение" }, { title: "Задачи" }],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  archived_at: null,
};
const profiles = [
  {
    key: "computer",
    title: "Компьютер",
    available: true,
    devices: [{ device: "computer", sources: ["camera", "microphone", "screen"] }],
  },
  { key: "mobile_app", title: "Мобильное приложение", available: false, devices: [] },
];

function json(body: unknown, status = 200, type = "application/json") {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": type } });
}

function stubApi(createResponse: () => Response) {
  const fetchMock = vi.fn(async (request: Request) => {
    const { pathname } = new URL(request.url);
    if (pathname.endsWith("/projects")) return json({ items: [project], next_cursor: null });
    if (pathname.endsWith("/device-profiles")) return json(profiles);
    if (pathname.endsWith("/interviews") && request.method === "POST") return createResponse();
    return json({ code: "not_found" }, 404, "application/problem+json");
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderForm() {
  return render(
    <NextIntlClientProvider locale="ru" messages={messages}>
      <QueryClientProvider client={makeQueryClient()}>
        <InterviewCreateForm defaultProjectId="p1" />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  push.mockReset();
});

describe("InterviewCreateForm", () => {
  it("профиль — радиокарточка со строкой источников; недоступный выключен и помечен «Скоро»", async () => {
    stubApi(() => json({}, 201));
    renderForm();

    const computer = await screen.findByRole("radio", { name: /Компьютер/ });
    expect(computer).toBeChecked();
    expect(screen.getAllByText("Компьютер: камера, микрофон, экран").length).toBeGreaterThan(0);

    const soon = screen.getByRole("radio", { name: /Мобильное приложение/ });
    expect(soon).toBeDisabled();
    expect(screen.getByText("Скоро")).toBeInTheDocument();
  });

  it("сводка справа: клиент → проект и число этапов шаблона", async () => {
    stubApi(() => json({}, 201));
    renderForm();

    expect(await screen.findByText("Клиент → Проект")).toBeInTheDocument();
    expect(screen.getByText("Сценарий скопируется из шаблона проекта: 2 этапа")).toBeInTheDocument();
  });

  it("показывает текст ошибки по code ответа API", async () => {
    stubApi(() => json({ code: "profile_unavailable", detail: "n/a" }, 422, "application/problem+json"));
    const user = userEvent.setup();
    renderForm();

    await user.type(await screen.findByLabelText("Название интервью"), "Тест");
    await user.click(screen.getByRole("button", { name: "Создать интервью" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(messages.errors.profile_unavailable);
    expect(push).not.toHaveBeenCalled();
  });

  it("не отправляет форму без названия", async () => {
    const fetchMock = stubApi(() => json({}, 201));
    const user = userEvent.setup();
    renderForm();

    await user.click(await screen.findByRole("button", { name: "Создать интервью" }));

    expect(await screen.findByText(messages.validation.required)).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([request]) => (request as Request).method === "POST")).toBe(false);
  });

  it("после создания переходит на карточку", async () => {
    stubApi(() => json({ id: "new-id" }, 201));
    const user = userEvent.setup();
    renderForm();

    await user.type(await screen.findByLabelText("Название интервью"), "Тест");
    await user.click(screen.getByRole("button", { name: "Создать интервью" }));

    await vi.waitFor(() => expect(push).toHaveBeenCalledWith("/interviews/new-id"));
  });
});
