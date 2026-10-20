import { describe, expect, it } from "vitest";
import { rulerTicks } from "./ruler";

describe("rulerTicks", () => {
  it("короткое интервью: штрих каждые 5 с, подпись каждые 30 с", () => {
    const ticks = rulerTicks(65_000);
    expect(ticks[0]).toEqual({ ms: 0, label: "00:00" });
    expect(ticks[1]).toEqual({ ms: 5_000, label: null });
    expect(ticks.filter((tick) => tick.label).map((tick) => tick.label)).toEqual(["00:00", "00:30", "01:00"]);
    expect(ticks.at(-1)?.ms).toBe(65_000);
  });

  it("среднее интервью: подпись каждую минуту", () => {
    const labels = rulerTicks(5 * 60_000)
      .filter((tick) => tick.label)
      .map((tick) => tick.label);
    expect(labels).toEqual(["00:00", "01:00", "02:00", "03:00", "04:00", "05:00"]);
  });

  it("длинное интервью: подписи реже, час — ч:мм:сс", () => {
    const labels = rulerTicks(2 * 3_600_000)
      .filter((tick) => tick.label)
      .map((tick) => tick.label);
    expect(labels.slice(0, 3)).toEqual(["00:00", "15:00", "30:00"]);
    expect(labels.at(-1)).toBe("2:00:00");
  });

  it("пустая шкала — без штрихов, число штрихов ограничено", () => {
    expect(rulerTicks(0)).toEqual([]);
    expect(rulerTicks(Number.NaN)).toEqual([]);
    expect(rulerTicks(10 * 3_600_000).length).toBeLessThan(150);
  });
});
