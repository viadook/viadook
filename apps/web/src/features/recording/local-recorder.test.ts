import { describe, expect, it } from "vitest";
import { fakeRecorders } from "./fake-recorder";
import { bitrateFor, ChunkRecorder, pickMimeType } from "./local-recorder";

describe("pickMimeType", () => {
  const chrome = (mime: string) => mime.startsWith("video/webm") || mime.startsWith("audio/webm");
  const safari = (mime: string) => mime.endsWith("/mp4");

  it("видео со звуком: VP9 + Opus, если есть", () => {
    expect(pickMimeType(chrome, "video", true)).toBe("video/webm;codecs=vp9,opus");
  });

  it("видео без звука не просит аудиокодек", () => {
    expect(pickMimeType(chrome, "video", false)).toBe("video/webm;codecs=vp9");
  });

  it("звук: Opus в WebM", () => {
    expect(pickMimeType(chrome, "audio", false)).toBe("audio/webm;codecs=opus");
  });

  it("Safari: MP4", () => {
    expect(pickMimeType(safari, "video", true)).toBe("video/mp4");
    expect(pickMimeType(safari, "audio", false)).toBe("audio/mp4");
  });

  it("ничего не поддерживается — null", () => {
    expect(pickMimeType(() => false, "video", true)).toBeNull();
  });
});

describe("bitrateFor", () => {
  it("звук лёгкий, камера богаче экрана", () => {
    expect(bitrateFor("microphone")).toBeLessThan(bitrateFor("screen"));
    expect(bitrateFor("screen")).toBeLessThan(bitrateFor("camera"));
  });
});

describe("ChunkRecorder", () => {
  it("нумерует куски по порядку, ждёт их сохранения и считает итоги", async () => {
    const { created, factory } = fakeRecorders();
    const saved: number[] = [];
    let t = 1000;
    const recorder = new ChunkRecorder({
      stream: {} as MediaStream,
      mimeType: "video/webm",
      bitsPerSecond: 1,
      recorderFactory: factory,
      now: () => t,
      onChunk: async ({ index }) => {
        await new Promise((resolve) => setTimeout(resolve, index === 0 ? 20 : 0));
        saved.push(index);
      },
    });
    expect(recorder.start()).toBe(1000);
    expect(created[0]?.timeslice).toBe(4000);
    created[0]?.emit(100);
    created[0]?.emit(0); // пустые куски браузер иногда присылает: пропускаем
    created[0]?.emit(250);
    t = 6500;
    const result = await recorder.stop();
    expect(saved).toEqual([0, 1]);
    expect(result).toEqual({ chunkCount: 2, totalBytes: 350, durationMs: 5500 });
  });

  it("сообщает, если запись остановилась сама", async () => {
    const { created, factory } = fakeRecorders();
    let ended = 0;
    const recorder = new ChunkRecorder({
      stream: {} as MediaStream,
      mimeType: "audio/webm",
      bitsPerSecond: 1,
      recorderFactory: factory,
      onChunk: () => {},
      onEnded: () => {
        ended += 1;
      },
    });
    recorder.start();
    created[0]?.emit(10);
    created[0]?.stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ended).toBe(1);
  });
});
