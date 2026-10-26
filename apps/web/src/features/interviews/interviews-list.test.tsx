import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InterviewSummary } from "@/api/generated/types.gen";
import { InterviewsList } from "@/features/interviews/interviews-list";
import { interviewItem, json, me, renderWithProviders, stubFetch } from "@/test-utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  // список хранит вкладку и поиск в адресе страницы; он общий для всех тестов файла и иначе подсовывает их следующему
  window.history.replaceState(null, "", "/");
});

function stubApi(summary: InterviewSummary, items = [interviewItem()]) {
  return stubFetch((_request, url) => {
    if (url.pathname.endsWith("/auth/me")) return json(me());
    if (url.pathname.endsWith("/interviews/summary")) return json(summary);
    if (url.pathname.endsWith("/interviews")) return json({ items, next_cursor: null });
    if (url.pathname.endsWith("/clients") || url.pathname.endsWith("/projects")) {
      return json({ items: [], next_cursor: null });
    }
    return undefined;
  });
}

/** Параметры всех запросов списка интервью (не сводки). */
function listCalls(fetchMock: ReturnType<typeof stubFetch>) {
  return fetchMock.mock.calls
    .map(([request]) => new URL((request as Request).url))
    .filter((url) => url.pathname.endsWith("/interviews"));
}

describe("InterviewsList", () => {
  it("показывает счётчики и открывает «Идут сейчас», если есть активные", async () => {
    const fetchMock = stubApi({ active: 2, planned: 5, finished: 7 });
    renderWithProviders(<InterviewsList />);

    const active = await screen.findByRole("tab", { name: /Идут сейчас/ });
    await waitFor(() => expect(active).toHaveAttribute("aria-selected", "true"));
    expect(active).toHaveTextContent("2");
    expect(screen.getByRole("tab", { name: /Запланированы/ })).toHaveTextContent("5");
    expect(screen.getByRole("tab", { name: /Завершены/ })).toHaveTextContent("7");
    expect(screen.getByRole("tab", { name: /Все/ })).toHaveTextContent("14");

    await screen.findByText("Тестовое интервью");
    const url = listCalls(fetchMock).at(-1);
    expect(url?.searchParams.getAll("status")).toEqual(["waiting", "running", "paused"]);
  });

  it("без активных открывает «Запланированы»", async () => {
    const fetchMock = stubApi({ active: 0, planned: 3, finished: 1 });
    renderWithProviders(<InterviewsList />);

    const planned = await screen.findByRole("tab", { name: /Запланированы/ });
    await waitFor(() => expect(planned).toHaveAttribute("aria-selected", "true"));
    await waitFor(() =>
      expect(listCalls(fetchMock).at(-1)?.searchParams.getAll("status")).toEqual(["planned"]),
    );
  });

  it("вкладка «Все» не фильтрует по статусу, поиск уходит параметром q", async () => {
    const fetchMock = stubApi({ active: 0, planned: 0, finished: 4 });
    const user = userEvent.setup();
    renderWithProviders(<InterviewsList />);

    const all = await screen.findByRole("tab", { name: /Все/ });
    await waitFor(() => expect(all).toHaveAttribute("aria-selected", "true"));
    await screen.findByText("Тестовое интервью");
    expect(listCalls(fetchMock).at(-1)?.searchParams.has("status")).toBe(false);

    await user.type(screen.getByRole("searchbox", { name: "Поиск интервью" }), "скрипт");
    await waitFor(() => expect(listCalls(fetchMock).at(-1)?.searchParams.get("q")).toBe("скрипт"), {
      timeout: 2000,
    });
  });

  it("пустая вкладка «Идут сейчас» ведёт к запланированным", async () => {
    stubApi({ active: 1, planned: 2, finished: 0 }, []);
    const user = userEvent.setup();
    renderWithProviders(<InterviewsList />);

    expect(await screen.findByText("Сейчас нет идущих интервью.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Открыть запланированные" }));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /Запланированы/ })).toHaveAttribute("aria-selected", "true"),
    );
  });
});
