import { describe, expect, it } from "vitest";
import type { ResultFileOut } from "@/api/generated/types.gen";
import {
  activeSegment,
  buildTracks,
  clockTime,
  DRIFT_THRESHOLD_MS,
  formatBytes,
  formatClock,
  localTimeMs,
  needsDriftCorrection,
  offsetMs,
  percent,
  timelineDuration,
  trackGaps,
} from "./timeline";

const ORIGIN = "2026-10-19T23:00:00.000Z";

function file(partial: Partial<ResultFileOut> & { id: string }): ResultFileOut {
  return {
    role: "respondent",
    device: "computer",
    source: "screen",
    kind: "video",
    segment_no: 1,
    file_name: "f.webm",
    mime_type: "video/webm",
    status: "completed",
    started_at: ORIGIN,
    ended_at: null,
    duration_ms: 10_000,
    size_bytes: 1000,
    available: true,
    origin: "server_egress",
    primary: true,
    sync_method: "server_clock",
    sync_error_ms: null,
    ...partial,
  };
}

/** Экран: сегмент 1 на 0–10 с, пауза, сегмент 2 на 15–25 с. */
const screen = buildTracks(
  [
    file({ id: "s2", segment_no: 2, started_at: "2026-10-19T23:00:15.000Z" }),
    file({ id: "s1", segment_no: 1 }),
    file({ id: "cam", source: "camera", duration_ms: 25_000 }),
  ],
  ORIGIN,
).find((t) => t.source === "screen");

if (!screen) throw new Error("track not built");

describe("buildTracks", () => {
  it("сливает сегменты одного источника в одну дорожку по порядку смещения", () => {
    expect(screen.segments.map((s) => [s.fileId, s.offsetMs, s.durationMs])).toEqual([
      ["s1", 0, 10_000],
      ["s2", 15_000, 10_000],
    ]);
  });

  it("на шкалу идут только основные файлы: запасная копия не дублирует дорожку", () => {
    const tracks = buildTracks(
      [
        file({ id: "server", source: "camera" }),
        file({ id: "device", source: "camera", origin: "client_local", primary: false }),
      ],
      ORIGIN,
    );
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.segments.map((x) => x.fileId)).toEqual(["server"]);
  });

  it("разные роли и устройства — разные дорожки", () => {
    const tracks = buildTracks(
      [
        file({ id: "a" }),
        file({ id: "b", role: "interviewer" }),
        file({ id: "c", device: "phone" }),
        file({ id: "d", segment_no: 2 }),
      ],
      ORIGIN,
    );
    expect(tracks).toHaveLength(3);
  });

  it("пропускает недоступные файлы и файлы без длительности или начала", () => {
    const tracks = buildTracks(
      [
        file({ id: "a", available: false }),
        file({ id: "b", duration_ms: null }),
        file({ id: "c", started_at: null }),
        file({ id: "d", duration_ms: 0 }),
      ],
      ORIGIN,
    );
    expect(tracks).toEqual([]);
  });

  it("смещение до начала интервью не уходит в минус", () => {
    const [track] = buildTracks([file({ id: "a", started_at: "2026-10-19T22:59:59.500Z" })], ORIGIN);
    expect(track.segments[0].offsetMs).toBe(0);
  });
});

describe("activeSegment", () => {
  it("начало сегмента входит, конец нет", () => {
    expect(activeSegment(screen, 0)?.fileId).toBe("s1");
    expect(activeSegment(screen, 9_999)?.fileId).toBe("s1");
    expect(activeSegment(screen, 10_000)).toBeNull();
    expect(activeSegment(screen, 15_000)?.fileId).toBe("s2");
    expect(activeSegment(screen, 24_999)?.fileId).toBe("s2");
    expect(activeSegment(screen, 25_000)).toBeNull();
  });

  it("в разрыве между сегментами записи нет", () => {
    expect(activeSegment(screen, 12_000)).toBeNull();
  });
});

describe("localTimeMs", () => {
  it("считает время от начала файла и не выходит за его границы", () => {
    const second = screen.segments[1];
    expect(localTimeMs(second, 15_000)).toBe(0);
    expect(localTimeMs(second, 18_250)).toBe(3_250);
    expect(localTimeMs(second, 40_000)).toBe(10_000);
    expect(localTimeMs(second, 1_000)).toBe(0);
  });
});

describe("needsDriftCorrection", () => {
  it("порог 150 мс: ровно порог — не перематываем, больше — перематываем", () => {
    expect(DRIFT_THRESHOLD_MS).toBe(150);
    expect(needsDriftCorrection(1_000, 1_150)).toBe(false);
    expect(needsDriftCorrection(1_000, 1_151)).toBe(true);
    expect(needsDriftCorrection(1_151, 1_000)).toBe(true);
    expect(needsDriftCorrection(1_000, 1_000)).toBe(false);
  });

  it("порог можно задать", () => {
    expect(needsDriftCorrection(0, 80, 50)).toBe(true);
  });
});

describe("trackGaps", () => {
  it("находит разрыв между сегментами и хвост до конца шкалы", () => {
    expect(trackGaps(screen, 30_000)).toEqual([
      { fromMs: 10_000, toMs: 15_000 },
      { fromMs: 25_000, toMs: 30_000 },
    ]);
  });

  it("находит промежуток до первого сегмента", () => {
    const [track] = buildTracks([file({ id: "a", started_at: "2026-10-19T23:00:02.000Z" })], ORIGIN);
    expect(trackGaps(track, 12_000)).toEqual([{ fromMs: 0, toMs: 2_000 }]);
  });

  it("сплошная запись без разрывов", () => {
    const [track] = buildTracks([file({ id: "a" })], ORIGIN);
    expect(trackGaps(track, 10_000)).toEqual([]);
  });
});

describe("timelineDuration", () => {
  it("между началом и концом интервью", () => {
    expect(timelineDuration(ORIGIN, "2026-10-19T23:02:00.000Z", [])).toBe(120_000);
  });

  it("без конца — по самому позднему сегменту или метке", () => {
    expect(timelineDuration(ORIGIN, null, [screen])).toBe(25_000);
    expect(timelineDuration(ORIGIN, null, [screen], [40_000])).toBe(40_000);
    expect(timelineDuration(null, null, [])).toBe(0);
  });
});

describe("clockTime", () => {
  it("прибавляет реальное время с учётом скорости и ограничивает шкалой", () => {
    expect(clockTime(1_000, 500, 1, 60_000)).toBe(1_500);
    expect(clockTime(1_000, 500, 2, 60_000)).toBe(2_000);
    expect(clockTime(59_900, 500, 1, 60_000)).toBe(60_000);
    expect(clockTime(1_000, -5_000, 1, 60_000)).toBe(0);
  });
});

describe("форматирование", () => {
  it("formatClock: мм:сс и ч:мм:сс", () => {
    expect(formatClock(0)).toBe("00:00");
    expect(formatClock(999)).toBe("00:00");
    expect(formatClock(65_400)).toBe("01:05");
    expect(formatClock(3_599_000)).toBe("59:59");
    expect(formatClock(3_661_000)).toBe("1:01:01");
    expect(formatClock(-5)).toBe("00:00");
  });

  it("formatBytes", () => {
    expect(formatBytes(512)).toBe("512 Б");
    expect(formatBytes(1_500)).toBe("1.5 КБ");
    expect(formatBytes(538_223)).toBe("538 КБ");
    expect(formatBytes(2_000_000)).toBe("2 МБ");
  });

  it("offsetMs и percent", () => {
    expect(offsetMs("2026-10-19T23:00:01.500Z", ORIGIN)).toBe(1_500);
    expect(percent(5_000, 20_000)).toBe(25);
    expect(percent(50_000, 20_000)).toBe(100);
    expect(percent(1, 0)).toBe(0);
  });
});
