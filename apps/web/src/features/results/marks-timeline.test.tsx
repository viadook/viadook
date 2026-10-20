import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import messages from "../../../messages/ru.json";
import type { TimelineMark, TimelinePause } from "./marks";
import { AgendaList, MarksTimeline } from "./marks-timeline";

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
    depth: null,
    comment: null,
  },
  {
    id: "m2",
    kind: "interval",
    startMs: 30_000,
    endMs: 50_000,
    label: null,
    stage: "Задача 1 / Шаг 2",
    depth: 1,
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

  const stubRect = (strip: HTMLElement) => {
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
  };

  it("нажатие на полосу перематывает по положению курсора", () => {
    const onSeek = vi.fn();
    wrap(<MarksTimeline totalMs={120_000} timeMs={0} pauses={[]} marks={[]} onSeek={onSeek} />);
    const strip = screen.getByTestId("marks-timeline");
    stubRect(strip);
    fireEvent.pointerDown(strip, { clientX: 300, pointerId: 1 });
    expect(onSeek).toHaveBeenCalledWith(60_000);
  });

  it("перетаскивание перематывает, пока кнопка нажата; наведение показывает время", () => {
    const onSeek = vi.fn();
    wrap(<MarksTimeline totalMs={120_000} timeMs={0} pauses={[]} marks={[]} onSeek={onSeek} />);
    const strip = screen.getByTestId("marks-timeline");
    stubRect(strip);
    fireEvent.pointerMove(strip, { clientX: 200, pointerId: 1 });
    expect(onSeek).not.toHaveBeenCalled();
    expect(screen.getByText("00:30", { selector: "span.rounded" })).toBeInTheDocument();

    fireEvent.pointerDown(strip, { clientX: 200, pointerId: 1 });
    fireEvent.pointerMove(strip, { clientX: 400, pointerId: 1 });
    expect(onSeek).toHaveBeenLastCalledWith(90_000);
    fireEvent.pointerUp(strip, { clientX: 400, pointerId: 1 });
    onSeek.mockClear();
    fireEvent.pointerMove(strip, { clientX: 300, pointerId: 1 });
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("рисует линейку с подписями и маркер текущего времени", () => {
    wrap(<MarksTimeline totalMs={120_000} timeMs={60_000} pauses={[]} marks={[]} onSeek={vi.fn()} />);
    expect(screen.getByText("01:30")).toBeInTheDocument();
    expect(screen.getByTestId("timeline-cursor")).toHaveStyle({ left: "50%" });
  });

  it("ползунок для клавиатуры перематывает", () => {
    const onSeek = vi.fn();
    wrap(<MarksTimeline totalMs={120_000} timeMs={0} pauses={[]} marks={[]} onSeek={onSeek} />);
    fireEvent.change(screen.getByRole("slider", { name: "Положение на общей шкале" }), {
      target: { value: "5000" },
    });
    expect(onSeek).toHaveBeenCalledWith(5000);
  });
});

describe("AgendaList", () => {
  it("показывает время и комментарий, клик переходит к метке", async () => {
    const onSeek = vi.fn();
    wrap(<AgendaList marks={marks} pauses={pauses} onSeek={onSeek} />);
    expect(screen.getByText("00:30 – 00:50")).toBeInTheDocument();
    expect(screen.getByText("Долго искал кнопку")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Перейти к метке: Метка из скрипта" }));
    expect(onSeek).toHaveBeenCalledWith(10_000);
  });

  it("без меток — пояснение", () => {
    wrap(<AgendaList marks={[]} onSeek={vi.fn()} />);
    expect(screen.getByText("Меток нет.")).toBeInTheDocument();
  });
});
