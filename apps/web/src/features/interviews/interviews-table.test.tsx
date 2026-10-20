import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InterviewsTable } from "@/features/interviews/interviews-table";
import { interviewItem, renderWithProviders } from "@/test-utils";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

beforeEach(() => {
  push.mockReset();
});

describe("InterviewsTable", () => {
  it("показывает «Клиент / Проект» под названием и ведущего", () => {
    renderWithProviders(
      <InterviewsTable
        meId="u-me"
        items={[interviewItem({ status: "running", lead: { id: "u-other", display_name: "Игорь" } })]}
      />,
    );
    expect(screen.getByText("Клиент / Проект")).toBeInTheDocument();
    expect(screen.getByText("Игорь", { selector: "td" })).toBeInTheDocument();
    expect(screen.getByText("Ведёт: Игорь")).toBeInTheDocument();
  });

  it("внутри проекта контекст «Клиент / Проект» не нужен", () => {
    renderWithProviders(<InterviewsTable meId="u-me" variant="project" items={[interviewItem()]} />);
    expect(screen.queryByText("Клиент / Проект")).not.toBeInTheDocument();
  });

  it("щелчок по строке открывает карточку, а кнопка действия работает отдельно", async () => {
    const user = userEvent.setup();
    renderWithProviders(<InterviewsTable meId="u-me" items={[interviewItem()]} />);

    const row = screen.getByRole("row", { name: /Тестовое интервью/ });
    await user.click(within(row).getByText("Клиент / Проект"));
    expect(push).toHaveBeenCalledWith("/interviews/i1");

    push.mockReset();
    await user.click(within(row).getByRole("link", { name: "Открыть" }));
    expect(push).not.toHaveBeenCalled();
  });

  it("у столбцов есть scope, у таблицы — подпись", () => {
    renderWithProviders(<InterviewsTable meId="u-me" items={[interviewItem()]} />);
    expect(screen.getByRole("table", { name: "Интервью" })).toBeInTheDocument();
    for (const header of screen.getAllByRole("columnheader")) {
      expect(header).toHaveAttribute("scope", "col");
    }
  });

  it("архивное интервью помечено и без кнопки действия", () => {
    renderWithProviders(
      <InterviewsTable meId="u-me" items={[interviewItem({ archived_at: "2026-10-20T11:00:00Z" })]} />,
    );
    expect(screen.getByText("В архиве")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Открыть" })).not.toBeInTheDocument();
  });
});
