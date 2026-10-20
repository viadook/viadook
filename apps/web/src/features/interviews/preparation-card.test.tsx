import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InterviewDetail } from "@/api/generated/types.gen";
import { PreparationCard } from "@/features/interviews/preparation-card";
import { useRespondentLink } from "@/features/interviews/use-respondent-link";
import { interviewItem, json, renderWithProviders, stubFetch } from "@/test-utils";

afterEach(() => {
  vi.unstubAllGlobals();
});

function detail(overrides: Partial<InterviewDetail> = {}): InterviewDetail {
  return {
    ...interviewItem(),
    required_sources: {},
    stages: [{ id: "s1", title: "Введение", position: 0, children: [] }],
    respondent_link: null,
    ...overrides,
  };
}

function Harness({ interview }: { interview: InterviewDetail }) {
  const link = useRespondentLink(interview);
  return <PreparationCard interview={interview} link={link} />;
}

function stubApi(onIssue = vi.fn()) {
  stubFetch((request, url) => {
    if (url.pathname.endsWith("/device-profiles")) {
      return json([{ key: "computer", title: "Компьютер", available: true, devices: [] }]);
    }
    if (url.pathname.endsWith("/respondent-link") && request.method === "POST") {
      onIssue();
      return json({ url: "http://x/r/token", expires_at: "2026-10-27T10:00:00Z" }, 201);
    }
    return undefined;
  });
  return onIssue;
}

describe("PreparationCard", () => {
  it("без ссылки: пункт «нужно сделать» и кнопка выпуска", async () => {
    const onIssue = stubApi();
    const user = userEvent.setup();
    renderWithProviders(<Harness interview={detail()} />);

    expect(screen.getByText("Сценарий: 1 этап")).toBeInTheDocument();
    expect(screen.getByText("Ссылка для респондента: не выпущена")).toBeInTheDocument();
    expect(await screen.findByText("Профиль устройств: Компьютер")).toBeInTheDocument();
    expect(screen.getAllByText("Нужно сделать")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Выпустить ссылку" }));
    await waitFor(() => expect(onIssue).toHaveBeenCalled());
  });

  it("со ссылкой всё готово и кнопки выпуска нет", () => {
    stubApi();
    renderWithProviders(
      <Harness
        interview={detail({
          respondent_link: {
            created_at: "2026-10-20T10:00:00Z",
            expires_at: "2026-10-27T10:00:00Z",
            expired: false,
          },
        })}
      />,
    );
    const list = screen.getByRole("list");
    expect(within(list).getAllByText("Готово")).toHaveLength(3);
    expect(within(list).getByText(/выпущена, действует до/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Выпустить ссылку" })).not.toBeInTheDocument();
  });

  it("пустой сценарий — «этапов нет»", () => {
    stubApi();
    renderWithProviders(<Harness interview={detail({ stages: [] })} />);
    expect(screen.getByText("Сценарий: этапов нет")).toBeInTheDocument();
  });
});
