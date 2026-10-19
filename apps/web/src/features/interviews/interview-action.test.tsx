import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import type { InterviewStatus } from "@/api/generated/types.gen";
import { InterviewAction } from "@/features/interviews/interview-action";
import messages from "../../../messages/ru.json";

const me = "user-me";
const other = { id: "user-other", display_name: "Игорь" };

function renderAction(
  status: InterviewStatus,
  lead: { id: string; display_name: string } | null,
  onCard = false,
) {
  return render(
    <NextIntlClientProvider locale="ru" messages={messages}>
      <InterviewAction interview={{ id: "i1", status, lead }} meId={me} onCard={onCard} />
    </NextIntlClientProvider>,
  );
}

describe("InterviewAction", () => {
  it("planned: ссылка «Открыть» на карточку", () => {
    renderAction("planned", null);
    expect(screen.getByRole("link", { name: "Открыть" })).toHaveAttribute("href", "/interviews/i1");
  });

  it("planned на карточке: «Открыть комнату»", () => {
    renderAction("planned", null, true);
    expect(screen.getByRole("link", { name: "Открыть комнату" })).toHaveAttribute(
      "href",
      "/interviews/i1/room",
    );
  });

  it.each(["waiting", "running", "paused"] as const)("%s и ведущий я: «Войти в комнату»", (status) => {
    renderAction(status, { id: me, display_name: "Я" });
    expect(screen.getByRole("link", { name: "Войти в комнату" })).toHaveAttribute(
      "href",
      "/interviews/i1/room",
    );
  });

  it.each(["waiting", "running", "paused"] as const)("%s и ведёт другой: подпись без входа", (status) => {
    renderAction(status, other);
    expect(screen.getByText("Ведёт: Игорь")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("finished: «Результаты»", () => {
    renderAction("finished", null);
    expect(screen.getByRole("link", { name: "Результаты" })).toHaveAttribute(
      "href",
      "/interviews/i1/results",
    );
  });
});
