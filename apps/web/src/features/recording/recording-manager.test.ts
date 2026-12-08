import { describe, expect, it } from "vitest";
import { MemoryChunkStore } from "./chunk-store";
import { FakeRecorder, fakeRecorders } from "./fake-recorder";
import { RecordingManager, type SourceStream } from "./recording-manager";
import { FakeLocks, FakeTransport, journal } from "./test-helpers";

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

  it("отправляет начало сегмента экрана по событию start, если первый кадр запоздал", async () => {
    let now = 5_000;
    const recorder = new FakeRecorder();
    recorder.start = () => {
      recorder.state = "recording";
    };
    const { manager, store, transport } = setup({
      now: () => now,
      recorderFactory: () => recorder as unknown as MediaRecorder,
    });
    await manager.start(input({ source: "screen", hasSyncAudio: false }));
    expect(transport.started).toEqual([]);

    now = 5_250;
    recorder.onstart?.();
    now = 9_250;
    recorder.emit(100);
    await manager.stopAll();
    await manager.idle();

    expect(transport.started[0]?.started_at_ms).toBe(5_290);
    expect(await store.listJournals("s")).toEqual([]);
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

  describe("сбой записи куска на устройство", () => {
    /** Хранилище, которое не принимает куски с перечисленными номерами. */
    function failingStore(failIndexes: number[]) {
      const store = new MemoryChunkStore();
      const putChunk = store.putChunk.bind(store);
      store.putChunk = async (localId, index, data) => {
        if (failIndexes.includes(index)) throw new DOMException("quota", "QuotaExceededError");
        return putChunk(localId, index, data);
      };
      return store;
    }

    it("закрывает сегмент по записанным кускам и продолжает новым", async () => {
      const errors: unknown[] = [];
      let n = 0;
      // Сбой только у куска №2 первого сегмента
      const store = failingStore([2]);
      const { transport, recorders, manager } = setup({
        store,
        onError: (error) => errors.push(error),
        newId: () => `seg-${++n}`,
      });
      await manager.start(input());
      recorders.created[0]?.emit(100);
      recorders.created[0]?.emit(200);
      recorders.created[0]?.emit(300); // не записался
      recorders.created[0]?.emit(400); // после потери сегмент уже закрыт: этот кусок не нужен
      await sleep(20);

      expect(errors).toHaveLength(1);
      expect(recorders.created).toHaveLength(2);
      expect(manager.isRecording("camera")).toBe(true);

      recorders.created[1]?.emit(50);
      await manager.stop("camera");
      await manager.idle();

      // первый сегмент закрыт по двум записанным кускам, а не по трём или четырём
      expect(transport.completed).toEqual([
        { chunk_count: 2, total_bytes: 300, duration_ms: 0 },
        { chunk_count: 1, total_bytes: 50, duration_ms: 0 },
      ]);
      expect(transport.started).toHaveLength(2);
      expect(await store.listJournals("s")).toEqual([]);
    });

    it("если не записался даже первый кусок, пустой сегмент не отправляет и не начинает заново", async () => {
      const errors: unknown[] = [];
      const store = failingStore([0, 1, 2]);
      const { transport, recorders, manager } = setup({ store, onError: (error) => errors.push(error) });
      let released = 0;
      await manager.start(input({ release: () => (released += 1) }));
      recorders.created[0]?.emit(100);
      await sleep(20);

      expect(errors).toHaveLength(1);
      expect(recorders.created).toHaveLength(1);
      expect(manager.isRecording("camera")).toBe(false);
      expect(released).toBe(1);
      await manager.idle();
      expect(transport.started).toEqual([]);
      expect(await store.listJournals("s")).toEqual([]);
    });

    it("stop() во время перехода на новый сегмент не даёт ему начаться", async () => {
      const store = failingStore([1]);
      const { transport, recorders, manager } = setup({ store });
      let released = 0;
      await manager.start(input({ release: () => (released += 1) }));
      recorders.created[0]?.emit(100);
      await sleep(10);

      // закрытие первого сегмента задерживаем, чтобы успеть вызвать stop() посередине перехода
      let open: () => void = () => {};
      const gate = new Promise<void>((resolve) => (open = resolve));
      const saveJournal = store.saveJournal.bind(store);
      store.saveJournal = async (j) => {
        await gate;
        return saveJournal(j);
      };
      recorders.created[0]?.emit(200); // потерян
      await sleep(10);
      expect(manager.isRecording("camera")).toBe(false);
      await manager.stop("camera");
      open();
      await sleep(20);
      await manager.idle();

      expect(recorders.created).toHaveLength(1);
      expect(released).toBe(1);
      expect(transport.completed).toEqual([{ chunk_count: 1, total_bytes: 100, duration_ms: 0 }]);
    });

    it("сбой записи журнала не отбрасывает записанный кусок", async () => {
      const errors: unknown[] = [];
      const { store, transport, recorders, manager } = setup({ onError: (error) => errors.push(error) });
      await manager.start(input());
      const saveJournal = store.saveJournal.bind(store);
      store.saveJournal = async (j) => {
        if (j.chunksWritten === 1 && j.chunkCount === null) throw new Error("journal write failed");
        return saveJournal(j);
      };
      recorders.created[0]?.emit(100);
      await sleep(10);
      expect(errors).toHaveLength(1);
      await manager.stop("camera");
      await manager.idle();
      expect(transport.chunks.map((c) => c.index)).toEqual([0]);
      expect(transport.completed).toEqual([{ chunk_count: 1, total_bytes: 100, duration_ms: 0 }]);
      expect(recorders.created).toHaveLength(1);
    });
  });

  describe("две вкладки одного scope", () => {
    const settle = () => sleep(10);

    function tabs() {
      const store = new MemoryChunkStore();
      const locks = new FakeLocks();
      return {
        store,
        locks,
        a: setup({ store, locks, newId: () => "a-1" }),
        b: setup({ store, locks, newId: () => "b-1" }),
      };
    }

    it("вторая вкладка не закрывает запись, которая ещё идёт в первой", async () => {
      const { store, locks, a, b } = tabs();
      await a.manager.start(input());
      a.recorders.created[0]?.emit(100);
      await settle();

      expect(await b.manager.resumeLeftovers()).toBe(0);
      b.manager.flush();
      await b.manager.idle();
      expect(b.transport.started).toEqual([]);
      expect(b.transport.completed).toEqual([]);
      expect(await store.listJournals("s")).toHaveLength(1);

      // первая вкладка дописывает без ошибок: кусок не отвергнут, сегмент собран целиком
      a.recorders.created[0]?.emit(200);
      await a.manager.stop("camera");
      await a.manager.idle();
      expect(a.transport.chunks.map((c) => c.index)).toEqual([0, 1]);
      expect(a.transport.completed).toEqual([{ chunk_count: 2, total_bytes: 300, duration_ms: 0 }]);
      expect(await store.listJournals("s")).toEqual([]);
      await settle();
      expect(locks.held.size).toBe(0);
    });

    it("забирает журнал брошенной вкладки: блокировки у неё нет", async () => {
      const { store, a, b } = tabs();
      const j = journal({ chunksWritten: 1, totalBytes: 4, chunkCount: null });
      await store.saveJournal(j);
      await store.putChunk(j.localId, 0, new Blob([new Uint8Array(4)]));

      expect(await b.manager.resumeLeftovers()).toBe(1);
      b.manager.flush();
      await b.manager.idle();
      expect(b.transport.completed).toEqual([{ chunk_count: 1, total_bytes: 4, duration_ms: 0 }]);
      expect(a.transport.started).toEqual([]);
    });

    it("после закрытия менеджера его журнал можно забрать", async () => {
      const { a, b, locks } = tabs();
      await a.manager.start(input({ source: "microphone", kind: "audio", hasSyncAudio: false }));
      a.recorders.created[0]?.emit(10);
      await settle();
      expect(await b.manager.resumeLeftovers()).toBe(0);

      a.manager.dispose();
      await settle();
      expect(locks.held.size).toBe(0);
      expect(await b.manager.resumeLeftovers()).toBe(1);
    });

    it("не берёт журнал второй раз, если уже загружает его", async () => {
      const { store, b } = tabs();
      const j = journal({ chunksWritten: 1, totalBytes: 4, chunkCount: null });
      await store.saveJournal(j);
      await store.putChunk(j.localId, 0, new Blob([new Uint8Array(4)]));
      expect(await b.manager.resumeLeftovers()).toBe(1);
      expect(await b.manager.resumeLeftovers()).toBe(0);
    });

    it("пустой журнал брошенной вкладки удаляет, а чужой scope не трогает", async () => {
      const { store, b } = tabs();
      await store.saveJournal(journal({ localId: "empty", chunksWritten: 0 }));
      await store.saveJournal(journal({ localId: "other", scope: "other", chunksWritten: 1 }));
      expect(await b.manager.resumeLeftovers()).toBe(0);
      expect(await store.listJournals("s")).toEqual([]);
      expect(await store.listJournals("other")).toHaveLength(1);
    });

    it("без Web Locks владелец виден по отметке в журнале", async () => {
      const store = new MemoryChunkStore();
      let now = 1_000;
      const mk = (id: string) => setup({ store, locks: null, ownerNow: () => now, newId: () => id });
      const a = mk("a-1");
      const b = mk("b-1");
      await a.manager.start(input());
      a.recorders.created[0]?.emit(100);
      await settle();
      expect(await b.manager.resumeLeftovers()).toBe(0);
      expect(await store.listJournals("s")).toHaveLength(1);

      // вкладка A пропала: её отметка устарела, журнал можно забрать
      now += 120_000;
      expect(await b.manager.resumeLeftovers()).toBe(1);
      a.manager.dispose();
      b.manager.dispose();
    });
  });
});
