import { describe, expect, it } from "vitest";
import { readDevices } from "@/features/interviews/device-sources";

describe("readDevices", () => {
  it("читает устройства и источники", () => {
    expect(
      readDevices({ devices: [{ device: "computer", sources: ["camera", "microphone", "screen"] }] }),
    ).toEqual([{ device: "computer", sources: ["camera", "microphone", "screen"] }]);
  });

  it("отбрасывает неизвестное и повреждённое", () => {
    expect(readDevices({})).toEqual([]);
    expect(readDevices({ devices: "x" })).toEqual([]);
    expect(
      readDevices({
        devices: [null, { device: "fridge", sources: [] }, { device: "phone", sources: ["camera", "radar"] }],
      }),
    ).toEqual([{ device: "phone", sources: ["camera"] }]);
  });
});
