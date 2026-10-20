import { describe, expect, it } from "vitest";
import { describeWhen } from "@/lib/when";

const now = new Date(2026, 9, 20, 14, 0);

describe("describeWhen", () => {
  it("сегодня — по календарному дню, а не по 24 часам", () => {
    expect(describeWhen(new Date(2026, 9, 20, 0, 5), now)).toEqual({ kind: "today" });
    expect(describeWhen(new Date(2026, 9, 20, 13, 59), now)).toEqual({ kind: "today" });
  });

  it("вчера: даже если прошло меньше суток", () => {
    expect(describeWhen(new Date(2026, 9, 19, 23, 59), now)).toEqual({ kind: "yesterday" });
    expect(describeWhen(new Date(2026, 9, 19, 0, 0), now)).toEqual({ kind: "yesterday" });
  });

  it("раньше — дата; год нужен, если он не текущий", () => {
    expect(describeWhen(new Date(2026, 9, 18, 12, 0), now)).toEqual({ kind: "date", sameYear: true });
    expect(describeWhen(new Date(2025, 11, 31, 12, 0), now)).toEqual({ kind: "date", sameYear: false });
  });
});
