import { describe, expect, it } from "vitest";
import { MemoryChunkStore } from "./chunk-store";
import { fakeRecorders } from "./fake-recorder";
import { RecordingManager, type SourceStream } from "./recording-manager";
import { FakeTransport, journal } from "./test-helpers";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.min(ms, 3)));
const webm = (mime: string) => mime.startsWith("video/webm") || mime.startsWith("audio/webm");

function input(over: Partial<SourceStream> = {}): SourceStream {
  return { source: "camera", kind: "video", stream: {} as MediaStream, hasSyncAudio: true, ...over };
}

function setup(overrides: Partial<ConstructorParameters<typeof RecordingManager>[0]> = {}) {
  const store = new MemoryChunkStore();
  const transport = new FakeTransport();
  const recorders = fakeRecorders();
  let n = 0;
  const manager = new RecordingManager({
    store,
    transport,
    scope: "s",
    isTypeSupported: webm,
    clock: () => ({ offsetMs: 40, rttMs: 20 }),
    recorderFactory: recorders.factory,
    now: () => 5_000,
    newId: () => `local-${++n}`,
    sleep,
    ...overrides,
  });
  return { store, transport, recorders, manager };
}

describe("RecordingManager", () => {
  it("пишет источник, отправляет куски и закрывает запись с итогами", async () => {
    const { transport, recorders, manager } = setup();
    expect(await manager.start(input())).toBe(true);
    expect(manager.isRecording("camera")).toBe(true);
    recorders.created[0]?.emit(100);
    recorders.created[0]?.emit(200);
    await manager.stop("camera");
    await manager.idle();

    expect(transport.started).toEqual([
      {
        source: "camera",
        mime_type: "video/webm;codecs=vp9,opus",
        has_sync_audio: true,
        started_at_ms: 5_040,
        clock_offset_ms: 40,
        clock_rtt_ms: 20,
      },
    ]);
    expect(transport.chunks.map((c) => c.index)).toEqual([0, 1]);
    expect(transport.completed).toEqual([{ chunk_count: 2, total_bytes: 300, duration_ms: 0 }]);
  });

  it("знает, есть ли в сегменте звук микрофона, и забывает после остановки", async () => {
    const { manager } = setup();
    await manager.start(input({ hasSyncAudio: true }));
    expect(manager.hasSyncAudio("camera")).toBe(true);
    await manager.stop("camera");
    expect(manager.isRecording("camera")).toBe(false);
    expect(manager.hasSyncAudio("camera")).toBe(false);
    await manager.start(input({ hasSyncAudio: false }));
    expect(manager.hasSyncAudio("camera")).toBe(false);
  });

  it("не запускает источник дважды и освобождает дорожки после остановки", async () => {
    const { recorders, manager } = setup();
    let released = 0;
    const stream = input({ release: () => (released += 1) });
    expect(await manager.start(stream)).toBe(true);
    expect(await manager.start(input())).toBe(false);
    recorders.created[0]?.emit(10);
    await manager.stopAll();
    expect(released).toBe(1);
  });

  it("если формат не поддерживается, не пишет и освобождает дорожки", async () => {
    const { manager } = setup({ isTypeSupported: () => false });
    let released = 0;
    expect(await manager.start(input({ release: () => (released += 1) }))).toBe(false);
    expect(released).toBe(1);
  });

  it("пустую запись не отправляет", async () => {
    const { transport, manager } = setup();
    await manager.start(input());
    await manager.stopAll();
    await manager.idle();
    expect(transport.started).toEqual([]);
  });

  it("без оценки часов запись всё равно создаётся", async () => {
    const { transport, recorders, manager } = setup({ clock: () => null });
    await manager.start(input({ source: "microphone", kind: "audio", hasSyncAudio: false }));
    recorders.created[0]?.emit(10);
    await manager.stopAll();
    await manager.idle();
    expect(transport.started[0]).toMatchObject({
      source: "microphone",
      has_sync_audio: true,
      started_at_ms: 5_000,
      clock_offset_ms: null,
    });
  });

  it("докачивает записи, оставшиеся после закрытой вкладки", async () => {
    const { store, transport, manager } = setup();
    const j = journal({ chunksWritten: 2, totalBytes: 9, chunkCount: null });
    await store.saveJournal(j);
    await store.putChunk(j.localId, 0, new Blob([new Uint8Array(4)]));
    await store.putChunk(j.localId, 1, new Blob([new Uint8Array(5)]));
    // чужая запись и пустая запись не трогаются
    await store.saveJournal(journal({ localId: "other", scope: "other", chunksWritten: 1 }));
    await store.saveJournal(journal({ localId: "empty", chunksWritten: 0 }));

    expect(await manager.resumeLeftovers()).toBe(1);
    manager.flush();
    await manager.idle();
    expect(transport.chunks.map((c) => c.index)).toEqual([0, 1]);
    expect(transport.completed).toEqual([{ chunk_count: 2, total_bytes: 9, duration_ms: 0 }]);
    expect(await store.listJournals("s")).toEqual([]);
    expect((await store.listJournals("other")).length).toBe(1);
  });

  it("после dispose() не пишет и не докачивает, даже если журналы читались во время закрытия", async () => {
    const { store, transport, manager } = setup();
    const j = journal({ chunksWritten: 1, totalBytes: 4, chunkCount: null });
    await store.saveJournal(j);
    await store.putChunk(j.localId, 0, new Blob([new Uint8Array(4)]));
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const listJournals = store.listJournals.bind(store);
    store.listJournals = async (scope) => {
      await gate;
      return listJournals(scope);
    };

    const resumed = manager.resumeLeftovers();
    manager.dispose();
    open();
    expect(await resumed).toBe(0);
    manager.flush();
    await manager.idle();
    expect(transport.started).toEqual([]);
    expect(transport.chunks).toEqual([]);
    expect(await store.pendingIndexes(j.localId)).toEqual([0]);

    let released = 0;
    expect(await manager.start(input({ release: () => (released += 1) }))).toBe(false);
    expect(released).toBe(1);
  });
});
