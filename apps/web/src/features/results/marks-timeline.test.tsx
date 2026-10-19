import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import messages from "../../../messages/ru.json";
import type { TimelineMark, TimelinePause } from "./marks";
import { MarksList, MarksTimeline } from "./marks-timeline";

// Подсказки Radix следят за размером через ResizeObserver, которого в jsdom нет
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const marks: TimelineMark[] = [
  {
    id: "m1",
    kind: "point",
    startMs: 10_000,
    endMs: null,
    label: "Метка из скрипта",
    stage: null,
    comment: null,
  },
  {
    id: "m2",
    kind: "interval",
    startMs: 30_000,
    endMs: 50_000,
    label: null,
    stage: "Задача 1 / Шаг 2",
    comment: "Долго искал кнопку",
  },
];
const pauses: TimelinePause[] = [{ fromMs: 60_000, toMs: 67_000, lost: ["screen"] }];

function wrap(ui: React.ReactNode) {
  return render(
    <NextIntlClientProvider locale="ru" messages={messages}>
      <TooltipProvider>{ui}</TooltipProvider>
    </NextIntlClientProvider>,
  );
}

describe("MarksTimeline", () => {
  it("рисует паузы и метки; щелчок по метке перематывает к её началу", async () => {
    const onSeek = vi.fn();
    wrap(<MarksTimeline totalMs={120_000} timeMs={0} pauses={pauses} marks={marks} onSeek={onSeek} />);
    expect(screen.getAllByTestId("timeline-pause")).toHaveLength(1);
    expect(screen.getAllByTestId("timeline-mark")).toHaveLength(2);

    await userEvent.click(screen.getByRole("button", { name: "Перейти к метке: Задача 1 / Шаг 2" }));
    expect(onSeek).toHaveBeenCalledWith(30_000);
  });

  it("щелчок по полосе перематывает по положению курсора", () => {
    const onSeek = vi.fn();
    wrap(<MarksTimeline totalMs={120_000} timeMs={0} pauses={[]} marks={[]} onSeek={onSeek} />);
    const strip = screen.getByTestId("marks-timeline");
    strip.getBoundingClientRect = () => ({
      left: 100,
      width: 400,
      top: 0,
      right: 500,
      bottom: 10,
      height: 10,
      x: 100,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.click(strip, { clientX: 300 });
    expect(onSeek).toHaveBeenCalledWith(60_000);
  });
});

describe("MarksList", () => {
  it("показывает время и комментарий, клик переходит к метке", async () => {
    const onSeek = vi.fn();
    wrap(<MarksList marks={marks} onSeek={onSeek} />);
    expect(screen.getByText("00:30 – 00:50")).toBeInTheDocument();
    expect(screen.getByText("Долго искал кнопку")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Перейти к метке: Метка из скрипта" }));
    expect(onSeek).toHaveBeenCalledWith(10_000);
  });

  it("без меток — пояснение", () => {
    wrap(<MarksList marks={[]} onSeek={vi.fn()} />);
    expect(screen.getByText("Меток нет.")).toBeInTheDocument();
  });
});
