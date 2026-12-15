import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnalysisOut, InsightReport, Transcript } from "@/api/generated/types.gen";
import { json, me, renderWithProviders, stubFetch } from "@/test-utils";
import { AnalysisView } from "./analysis-view";

const conversation = {
  observed_ms: 120_000,
  respondent_talk_ms: 40_000,
  interviewer_talk_ms: 20_000,
  silence_ms: 60_000,
  respondent_share: 0.667,
  respondent_turns: 6,
  interviewer_turns: 6,
  longest_respondent_turn_ms: 9000,
  longest_interviewer_turn_ms: 5000,
  answer_count: 6,
  answer_latency_median_ms: 2400,
  answer_latency_p90_ms: 6100,
  slow_answers: 1,
  interviewer_interruptions: 1,
  respondent_interruptions: 0,
};

const report: InsightReport = {
  schema_version: 1,
  interview_id: "i1",
  generated_at: "2026-10-21T10:00:00Z",
  duration_ms: 120_000,
  language: "ru",
  overall: conversation,
  stages: [
    {
      stage_id: "s1",
      path: ["Задача 1"],
      offset_ms: 0,
      end_offset_ms: 60_000,
      duration_ms: 60_000,
      index: 8,
      level: "usual",
      confidence: 0.9,
      insufficient_data: false,
      components: [{ key: "hesitation", score: 8, trust: 0.9, coverage: 1, details: { stall_seconds: 3 } }],
      conversation,
      event_counts: {},
      moment_ids: [],
    },
    {
      stage_id: "s2",
      path: ["Задача 2"],
      offset_ms: 60_000,
      end_offset_ms: 120_000,
      duration_ms: 60_000,
      index: 61,
      level: "high",
      confidence: 0.8,
      insufficient_data: false,
      components: [
        { key: "hesitation", score: 70, trust: 0.9, coverage: 1, details: { longest_stall_s: 14 } },
        { key: "face", score: null, trust: 0.5, coverage: 0, details: {} },
      ],
      conversation,
      event_counts: { stall: 1 },
      moment_ids: ["m-80000"],
    },
  ],
  moments: [
    {
      id: "m-80000",
      offset_ms: 80_000,
      end_offset_ms: 94_000,
      stage_id: "s2",
      polarity: "difficulty",
      score: 0.72,
      level: "strong",
      modalities: ["behavior", "speech"],
      signals: [
        {
          kind: "stall",
          strength: 0.8,
          offset_ms: 80_000,
          end_offset_ms: 94_000,
          params: { seconds: 14, screen_idle: 1 },
        },
        {
          kind: "trouble_phrase",
          strength: 0.6,
          offset_ms: 90_000,
          end_offset_ms: 93_000,
          params: { phrase: "не понимаю" },
        },
      ],
      respondent_quote: "Я не понимаю, куда тут нажать",
      interviewer_question: "Что вы ожидаете увидеть дальше?",
      mark_ids: [],
    },
  ],
  top_moment_ids: ["m-80000"],
  positive_moment_ids: [],
  series: {
    step_ms: 1000,
    difficulty: Array.from({ length: 120 }, (_, i) => (i > 80 && i < 94 ? 70 : 10)),
    components: {},
    respondent_speech: [],
    interviewer_speech: [],
    screen_activity: [],
  },
  modules: [
    { key: "audio", state: "used" },
    { key: "transcript", state: "used" },
    { key: "face", state: "skipped", reason: "model_missing" },
  ],
  provenance: {
    pipeline: "viadook",
    pipeline_version: "1",
    generated_at: "2026-10-21T10:00:00Z",
    manifest_sha256: "x",
    models: [],
    config: {},
    analysis_consent: true,
  },
};

const transcript: Transcript = {
  schema_version: 1,
  interview_id: "i1",
  language: "ru",
  model: {
    name: "w",
    version: "1",
    modality: "speech",
    task: "t",
    license: "MIT",
    trained_on: null,
    calibrated: false,
  },
  segments: [
    {
      track_id: "t",
      speaker: "respondent",
      offset_ms: 90_000,
      end_offset_ms: 93_000,
      text: "Я не понимаю, куда тут нажать",
      confidence: 0.9,
      hits: [{ kind: "confusion", phrase: "не понимаю", offset_ms: 90_000 }],
      fillers: 0,
    },
    {
      track_id: "t",
      speaker: "respondent",
      offset_ms: 10_000,
      end_offset_ms: 12_000,
      text: "Всё понятно",
      confidence: 0.9,
      hits: [],
      fillers: 0,
    },
  ],
} as Transcript;

function status(overrides: Partial<AnalysisOut> = {}): AnalysisOut {
  return {
    capabilities: { ffmpeg: true, transcript: true, face: false },
    can_start: true,
    cannot_start_reason: null,
    run: null,
    report_run_id: null,
    ...overrides,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("AnalysisView", () => {
  it("обновляет прогресс по событию и закрывает подключение при уходе со страницы", async () => {
    let listener: (() => void) | undefined;
    const close = vi.fn();
    const eventSource = vi.fn();
    class MockEventSource {
      close = close;
      constructor(url: string) {
        eventSource(url);
      }
      addEventListener(_name: string, callback: () => void) {
        listener = callback;
      }
    }
    vi.stubGlobal("EventSource", MockEventSource);
    let progress = 0.35;
    stubFetch((_request, url) =>
      url.pathname.endsWith("/analysis")
        ? json(status({ can_start: false, run: { ...runningRun(), progress } }))
        : undefined,
    );
    const view = renderWithProviders(<AnalysisView interviewId="i1" onWatch={() => {}} />);
    expect(await screen.findByRole("progressbar")).toHaveAttribute("aria-valuenow", "35");
    await waitFor(() => expect(eventSource).toHaveBeenCalledWith("/api/v1/interviews/i1/analysis/events"));
    progress = 0.7;
    listener?.();
    await waitFor(() => expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "70"));
    view.unmount();
    expect(close).toHaveBeenCalledOnce();
  });

  it("без запусков показывает форму: запуск недоступен без отметки о согласии, недоступные модули отключены", async () => {
    const calls: Array<{ method: string; body: unknown }> = [];
    stubFetch((request, url) => {
      if (url.pathname.endsWith("/analysis") && request.method === "GET") return json(status());
      if (url.pathname.endsWith("/analysis") && request.method === "POST") {
        return request.json().then((body) => {
          calls.push({ method: "POST", body });
          return json(status({ can_start: false, run: runningRun() }), 202);
        }) as unknown as Response;
      }
      return undefined;
    });
    renderWithProviders(<AnalysisView interviewId="i1" onWatch={() => {}} />);

    const submit = await screen.findByRole("button", { name: "Запустить анализ" });
    expect(submit).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /Анализ лица на сервере не настроен/ })).toBeDisabled();

    await userEvent.click(screen.getByRole("checkbox", { name: /Респондент согласился на анализ/ }));
    expect(submit).toBeEnabled();
    await userEvent.click(submit);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toEqual({ confirm_consent: true, transcript: true, face: false });
    expect(await screen.findByRole("progressbar")).toHaveAttribute("aria-valuenow", "35");
  });

  it("запуск, который нельзя начать, объясняет причину по коду", async () => {
    stubFetch((_request, url) =>
      url.pathname.endsWith("/analysis")
        ? json(status({ can_start: false, cannot_start_reason: "interview_not_finished" }))
        : undefined,
    );
    renderWithProviders(<AnalysisView interviewId="i1" onWatch={() => {}} />);
    expect(await screen.findByText("Анализ доступен после завершения интервью.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Запустить анализ" })).toBeDisabled();
  });

  it("неудачный запуск показывает причину и позволяет повторить", async () => {
    stubFetch((_request, url) =>
      url.pathname.endsWith("/analysis")
        ? json(
            status({
              run: {
                ...runningRun(),
                status: "failed",
                error_code: "no_usable_tracks",
                finished_at: "2026-10-21T10:00:00Z",
              },
            }),
          )
        : undefined,
    );
    renderWithProviders(<AnalysisView interviewId="i1" onWatch={() => {}} />);
    const failed = await screen.findByTestId("analysis-failed");
    expect(within(failed).getByText(/В записях нет ничего, что можно проанализировать/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Запустить анализ" })).toBeInTheDocument();
  });

  it("готовый отчёт: самый трудный этап, моменты с причиной, цитатой и вопросом; «Смотреть» передаёт время", async () => {
    const onWatch = vi.fn();
    stubFetch((_request, url) => {
      if (url.pathname.endsWith("/analysis/report")) return json(report);
      if (url.pathname.endsWith("/analysis/transcript")) return json(transcript);
      if (url.pathname.endsWith("/analysis"))
        return json(status({ report_run_id: "r1", run: { ...runningRun(), status: "done", progress: 1 } }));
      return undefined;
    });
    renderWithProviders(<AnalysisView interviewId="i1" onWatch={onWatch} />);

    const summary = await screen.findByTestId("summary");
    expect(within(summary).getByText("Задача 2")).toBeInTheDocument();
    expect(within(summary).getByText("Индекс 61 из 100")).toBeInTheDocument();

    const moment = await screen.findByTestId("moment");
    expect(within(moment).getByText("Молчал 14 с, экран не менялся")).toBeInTheDocument();
    expect(within(moment).getByText("Сказал: «не понимаю»")).toBeInTheDocument();
    expect(within(moment).getByText("Что вы ожидаете увидеть дальше?")).toBeInTheDocument();
    await userEvent.click(within(moment).getByRole("button", { name: "Смотреть момент 01:20 в записи" }));
    expect(onWatch).toHaveBeenCalledWith(80_000);

    // памятка свёрнута, но доступна; график продублирован текстом для экранных дикторов
    expect(screen.getByText("Как читать оценку")).toBeInTheDocument();
    expect(screen.getByTestId("how-to-read")).not.toHaveAttribute("open");
    expect(screen.getByTestId("chart-description")).toHaveTextContent("Задача 2: индекс 61, Высокий");

    const rows = screen.getAllByTestId("stage-row");
    expect(within(rows[1] as HTMLElement).getByTestId("stage-index")).toHaveTextContent("61");
    // строка этапа сама объясняет, откуда число и насколько ему доверять
    expect(within(rows[1] as HTMLElement).getByTestId("stage-explain")).toHaveTextContent(
      "В основном заминки · доверие высокое",
    );
    await userEvent.click(
      within(rows[1] as HTMLElement).getByRole("button", { name: "Смотреть этап Задача 2 с 01:00" }),
    );
    expect(onWatch).toHaveBeenCalledWith(60_000);
    await userEvent.click(
      within(rows[1] as HTMLElement).getByRole("button", { name: "Подробнее об этапе Задача 2" }),
    );
    expect(within(rows[1] as HTMLElement).getByTestId("component-hesitation")).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByTestId("component-face")).toHaveTextContent("нет данных");

    // расшифровка: по умолчанию только фразы затруднения, непонимание подсвечено
    const mark = await screen.findByTitle("непонимание");
    expect(mark).toHaveTextContent("не понимаю");
    const transcriptCard = mark.closest("[data-slot='card']") as HTMLElement;
    expect(within(transcriptCard).queryByText("Всё понятно")).not.toBeInTheDocument();
    await userEvent.click(within(transcriptCard).getByRole("radio", { name: "Вся расшифровка" }));
    expect(within(transcriptCard).getByText(/Всё понятно/)).toBeInTheDocument();
    expect(screen.getByTestId("behaviorogram")).toBeInTheDocument();

    expect(screen.getByText(/Лицо: пропущено — нет файла модели/)).toBeInTheDocument();
  });

  function stubReport(role: "admin" | "researcher") {
    return stubFetch((request, url) => {
      if (url.pathname.endsWith("/auth/me")) return json(me(role));
      if (url.pathname.endsWith("/analysis/r1/archive") && request.method === "POST") return json(status());
      if (url.pathname.endsWith("/analysis/report")) return json(report);
      if (url.pathname.endsWith("/analysis/transcript")) return json(transcript);
      if (url.pathname.endsWith("/analysis"))
        return json(status({ report_run_id: "r1", run: { ...runningRun(), status: "done", progress: 1 } }));
      return undefined;
    });
  }

  it("администратор скрывает анализ после подтверждения", async () => {
    const fetchMock = stubReport("admin");
    renderWithProviders(<AnalysisView interviewId="i1" onWatch={vi.fn()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Скрыть анализ" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Записи интервью не меняются/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Скрыть анализ" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([request]) => request.method === "POST" && request.url.endsWith("/analysis/r1/archive"),
        ),
      ).toBe(true),
    );
  });

  it("исследователь не видит кнопку «Скрыть анализ»", async () => {
    stubReport("researcher");
    renderWithProviders(<AnalysisView interviewId="i1" onWatch={vi.fn()} />);

    await screen.findByTestId("summary");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Скрыть анализ" })).not.toBeInTheDocument(),
    );
  });
});

function runningRun(): NonNullable<AnalysisOut["run"]> {
  return {
    id: "r1",
    status: "running",
    phase: "transcript",
    progress: 0.35,
    error_code: null,
    created_at: "2026-10-21T09:00:00Z",
    started_at: "2026-10-21T09:00:05Z",
    finished_at: null,
    modules: null,
    pipeline_version: null,
  };
}
