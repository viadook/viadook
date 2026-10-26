import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import { MemoryChunkStore, type RecordingJournal } from "./chunk-store";
import { FakeTransport, journal } from "./test-helpers";
import { sha256Hex, Uploader, type UploadProgress } from "./uploader";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.min(ms, 3)));

async function fill(store: MemoryChunkStore, j: RecordingJournal, sizes: number[]) {
  for (const [index, size] of sizes.entries()) {
    await store.putChunk(j.localId, index, new Blob([new Uint8Array(size)]));
    j.totalBytes += size;
    j.chunksWritten = index + 1;
  }
}

describe("Uploader", () => {
  it("отправляет куски по порядку, завершает запись и убирает её с устройства", async () => {
    const store = new MemoryChunkStore();
    const transport = new FakeTransport();
    const j = journal();
    await store.saveJournal(j);
    await fill(store, j, [10, 20, 30]);
    const uploader = new Uploader({ store, transport, sleep });
    uploader.add(j);
    j.chunkCount = 3;
    j.durationMs = 12_000;
    uploader.close(j);
    await uploader.idle();

    expect(transport.started).toHaveLength(1);
    expect(transport.started[0]).toMatchObject({
      source: "microphone",
      has_sync_audio: true,
      started_at_ms: 1000,
    });
    expect(transport.chunks.map((c) => [c.index, c.size])).toEqual([
      [0, 10],
      [1, 20],
      [2, 30],
    ]);
    expect(transport.completed).toEqual([{ chunk_count: 3, total_bytes: 60, duration_ms: 12_000 }]);
    expect(await store.pendingIndexes(j.localId)).toEqual([]);
    expect(await store.listJournals("s")).toEqual([]);
    expect(uploader.snapshot().recordings).toBe(0);
  });

  it("считает SHA-256 куска", async () => {
    expect(await sha256Hex(new Blob(["abc"]))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("повторяет после сбоя сети и не теряет куски", async () => {
    const store = new MemoryChunkStore();
    const transport = new FakeTransport();
    transport.failures = [new ApiError(0, "network_error", ""), new ApiError(503, "unavailable", "")];
    const j = journal({ chunkCount: 2, durationMs: 1 });
    await store.saveJournal(j);
    await fill(store, j, [5, 6]);
    const uploader = new Uploader({ store, transport, sleep, random: () => 0 });
    uploader.close(j);
    await uploader.idle();
    expect(transport.chunks.map((c) => c.index)).toEqual([0, 1]);
    expect(transport.completed).toHaveLength(1);
  });

  it("при ошибке 404 запись считается потерянной и удаляется", async () => {
    const store = new MemoryChunkStore();
    const transport = new FakeTransport();
    transport.failures = [new ApiError(404, "not_found", "")];
    const j = journal({ chunkCount: 1, durationMs: 1 });
    await store.saveJournal(j);
    await fill(store, j, [5]);
    const uploader = new Uploader({ store, transport, sleep });
    uploader.close(j);
    await uploader.idle();
    expect(transport.chunks).toEqual([]);
    expect(await store.listJournals("s")).toEqual([]);
  });

  it("при прочих 4xx (400, 403, 413) не удаляет куски, а повторяет", async () => {
    const store = new MemoryChunkStore();
    const transport = new FakeTransport();
    transport.failures = [
      new ApiError(400, "checksum_mismatch", ""),
      new ApiError(403, "forbidden", ""),
      new ApiError(413, "chunk_too_large", ""),
    ];
    const j = journal({ chunkCount: 2, durationMs: 1 });
    await store.saveJournal(j);
    await fill(store, j, [5, 6]);
    const uploader = new Uploader({ store, transport, sleep, random: () => 0 });
    uploader.close(j);
    await uploader.idle();
    expect(transport.chunks.map((c) => c.index)).toEqual([0, 1]);
    expect(transport.completed).toHaveLength(1);
  });

  it("сразу сообщает о недосланной записи, ещё до первой отправки", async () => {
    const store = new MemoryChunkStore();
    const transport = new FakeTransport();
    const j = journal({ chunkCount: 1, durationMs: 1 });
    await store.saveJournal(j);
    await fill(store, j, [5]);
    const seen: UploadProgress[] = [];
    const uploader = new Uploader({
      store,
      transport,
      sleep,
      canUploadLive: () => false,
      onProgress: (progress) => seen.push(progress),
    });
    uploader.add(j);
    expect(seen).toEqual([{ recordings: 1, pendingBytes: 5, uploadedBytes: 0, blocked: false }]);
    uploader.close(j);
    expect(uploader.snapshot().recordings).toBe(1);
    uploader.stop();
    await uploader.idle();
    expect(transport.chunks).toEqual([]);
  });

  it("после dispose() не оживает ни от close(), ни от flush(), ни от notify()", async () => {
    const store = new MemoryChunkStore();
    const transport = new FakeTransport();
    const j = journal({ chunkCount: 1, durationMs: 1 });
    await store.saveJournal(j);
    await fill(store, j, [5]);
    const seen: UploadProgress[] = [];
    const uploader = new Uploader({
      store,
      transport,
      sleep,
      canUploadLive: () => false,
      onProgress: (progress) => seen.push(progress),
    });
    uploader.add(j);
    await new Promise((resolve) => setTimeout(resolve, 10));
    uploader.dispose();
    const reported = seen.length;
    uploader.close(j);
    uploader.notify();
    uploader.flush();
    uploader.retry();
    await uploader.idle();
    expect(transport.chunks).toEqual([]);
    expect(transport.started).toEqual([]);
    expect(seen).toHaveLength(reported);
    expect(await store.pendingIndexes(j.localId)).toEqual([0]);
  });

  it("stop() обратим: новый close() запускает загрузку снова", async () => {
    const store = new MemoryChunkStore();
    const transport = new FakeTransport();
    const j = journal({ chunkCount: 1, durationMs: 1 });
    await store.saveJournal(j);
    await fill(store, j, [5]);
    const uploader = new Uploader({ store, transport, sleep });
    uploader.stop();
    uploader.close(j);
    await uploader.idle();
    expect(transport.completed).toHaveLength(1);
  });

  it("при 401 останавливается, но оставляет запись на устройстве", async () => {
    const store = new MemoryChunkStore();
    const transport = new FakeTransport();
    transport.failures = [new ApiError(401, "session_invalid", "")];
    const j = journal({ chunkCount: 1, durationMs: 1 });
    await store.saveJournal(j);
    await fill(store, j, [5]);
    const uploader = new Uploader({ store, transport, sleep });
    uploader.close(j);
    await uploader.idle();
    expect(uploader.snapshot().blocked).toBe(true);
    expect(await store.pendingIndexes(j.localId)).toEqual([0]);
    uploader.retry();
    await uploader.idle();
    expect(transport.completed).toHaveLength(1);
  });

  it("во время интервью ждёт свободного канала, после flush отправляет всё", async () => {
    const store = new MemoryChunkStore();
    const transport = new FakeTransport();
    const j = journal({ chunkCount: 1, durationMs: 1 });
    await store.saveJournal(j);
    await fill(store, j, [7]);
    let good = false;
    const uploader = new Uploader({ store, transport, sleep, canUploadLive: () => good });
    uploader.close(j);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(transport.chunks).toEqual([]);
    good = true;
    await uploader.idle();
    expect(transport.chunks).toHaveLength(1);

    const store2 = new MemoryChunkStore();
    const transport2 = new FakeTransport();
    const j2 = journal({ localId: "local-2", chunkCount: 1, durationMs: 1 });
    await store2.saveJournal(j2);
    await fill(store2, j2, [7]);
    const uploader2 = new Uploader({
      store: store2,
      transport: transport2,
      sleep,
      canUploadLive: () => false,
    });
    uploader2.close(j2);
    uploader2.flush();
    await uploader2.idle();
    expect(transport2.chunks).toHaveLength(1);
  });

  it("докачивает запись, у которой сервер уже создан", async () => {
    const store = new MemoryChunkStore();
    const transport = new FakeTransport();
    const j = journal({
      serverId: "srv-1",
      chunkCount: 3,
      chunksWritten: 3,
      totalBytes: 30,
      uploadedBytes: 10,
      durationMs: 1,
    });
    await store.saveJournal(j);
    await store.putChunk(j.localId, 1, new Blob([new Uint8Array(10)]));
    await store.putChunk(j.localId, 2, new Blob([new Uint8Array(10)]));
    const uploader = new Uploader({ store, transport, sleep });
    uploader.close(j);
    await uploader.idle();
    expect(transport.started).toEqual([]);
    expect(transport.chunks.map((c) => c.index)).toEqual([1, 2]);
    expect(transport.completed).toEqual([{ chunk_count: 3, total_bytes: 30, duration_ms: 1 }]);
  });
});
