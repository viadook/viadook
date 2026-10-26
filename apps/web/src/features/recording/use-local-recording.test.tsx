import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UploadTransport } from "./uploader";
import { useLocalRecording } from "./use-local-recording";

const calls = vi.hoisted(() => ({
  log: [] as string[],
  stopGate: Promise.resolve() as Promise<void>,
}));

vi.mock("./chunk-store", () => ({ openChunkStore: async () => ({}) }));
vi.mock("./clock-sync", () => ({ measureClock: async () => null }));
vi.mock("./transports", () => ({ readServerClockMs: async () => 0 }));
vi.mock("./recording-manager", () => {
  let counter = 0;
  class FakeManager {
    private readonly id = ++counter;
    static canRecord() {
      return true;
    }
    async resumeLeftovers() {
      calls.log.push(`resume ${this.id}`);
      return 0;
    }
    async stopAll() {
      calls.log.push(`stopAll ${this.id}`);
      await calls.stopGate;
    }
    dispose() {
      calls.log.push(`dispose ${this.id}`);
    }
    flush() {}
    retry() {}
    isRecording() {
      return false;
    }
    hasSyncAudio() {
      return false;
    }
    async stop() {}
  }
  return { RecordingManager: FakeManager };
});

const transport = {} as UploadTransport;
const base = {
  room: null,
  sources: [] as string[],
  recording: false,
  finished: false,
  transport,
};

/** Порядок закрытия и докачки; остановки записи (stopAll) хук вызывает и сам, они тут не важны. */
const order = () => calls.log.filter((entry) => !entry.startsWith("stopAll"));
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));

describe("useLocalRecording: смена менеджера в одной вкладке", () => {
  beforeEach(() => {
    calls.log.length = 0;
    calls.stopGate = Promise.resolve();
  });

  it("новый менеджер ждёт, пока прежний закроет свои журналы, и только потом докачивает оставшееся", async () => {
    let open: () => void = () => {};
    const { rerender } = renderHook((props) => useLocalRecording(props), {
      initialProps: { ...base, scope: "interviewer:1" },
    });
    await settle();
    expect(order()).toEqual(["resume 1"]);

    calls.stopGate = new Promise<void>((resolve) => (open = resolve));
    rerender({ ...base, scope: "interviewer:2" });
    await settle();
    // прежний менеджер ещё дописывает записи: его журналы заняты, новому рано их забирать
    expect(order()).toEqual(["resume 1"]);

    open();
    await settle();
    expect(order()).toEqual(["resume 1", "dispose 1", "resume 2"]);
  });
});
