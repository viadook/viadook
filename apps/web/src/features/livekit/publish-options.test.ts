import { describe, expect, it } from "vitest";
import {
  CAMERA_CAPTURE,
  CAMERA_PUBLISH,
  MICROPHONE_PUBLISH,
  SCREEN_CAPTURE,
  SCREEN_PUBLISH,
} from "./publish-options";
import { classifyEnableError } from "./sources";

describe("параметры публикации", () => {
  it("камера: без simulcast, VP8, высокий битрейт, разрешение важнее частоты кадров", () => {
    expect(CAMERA_PUBLISH).toMatchObject({
      simulcast: false,
      videoCodec: "vp8",
      degradationPreference: "maintain-resolution",
    });
    expect(CAMERA_PUBLISH.videoEncoding?.maxBitrate).toBeGreaterThanOrEqual(4_000_000);
    expect(CAMERA_CAPTURE.resolution).toMatchObject({ width: 1280, height: 720, frameRate: 30 });
  });

  it("микрофон: DTX выключен", () => {
    expect(MICROPHONE_PUBLISH.dtx).toBe(false);
  });

  it("экран: захват и публикация настроены на 30 кадров/с с приоритетом детализации", () => {
    expect(SCREEN_CAPTURE).toMatchObject({
      contentHint: "detail",
      resolution: { width: 1920, height: 1080, frameRate: 30 },
    });
    expect(SCREEN_PUBLISH).toMatchObject({
      simulcast: false,
      screenShareEncoding: { maxBitrate: 3_000_000, maxFramerate: 30 },
      degradationPreference: "maintain-resolution",
    });
    expect(SCREEN_PUBLISH.videoEncoding).toBeUndefined();
  });
});

describe("classifyEnableError", () => {
  it("различает отказ, отсутствие устройства и прочее", () => {
    expect(classifyEnableError(new DOMException("denied", "NotAllowedError"))).toBe("denied");
    expect(classifyEnableError(new DOMException("none", "NotFoundError"))).toBe("not_found");
    expect(classifyEnableError(new Error("boom"))).toBe("unknown");
    expect(classifyEnableError("строка")).toBe("unknown");
  });
});
