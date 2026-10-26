import type { LocalRecordingComplete, LocalRecordingIn, LocalRecordingOut } from "@/api/generated/types.gen";
import type { RecordingJournal } from "./chunk-store";
import type { LockApi } from "./journal-ownership";
import type { UploadTransport } from "./uploader";

export function journal(over: Partial<RecordingJournal> = {}): RecordingJournal {
  return {
    localId: "local-1",
    scope: "s",
    source: "microphone",
    mimeType: "audio/webm;codecs=opus",
    hasSyncAudio: true,
    startedAtMs: 1_000,
    clockOffsetMs: 12,
    clockRttMs: 30,
    serverId: null,
    chunkCount: null,
    chunksWritten: 0,
    totalBytes: 0,
    durationMs: null,
    uploadedBytes: 0,
    ...over,
  };
}

export class FakeTransport implements UploadTransport {
  started: LocalRecordingIn[] = [];
  chunks: { id: string; index: number; size: number; sha: string }[] = [];
  completed: LocalRecordingComplete[] = [];
  failures: unknown[] = [];

  async start(body: LocalRecordingIn) {
    this.maybeFail();
    this.started.push(body);
    return { id: "srv-1", received_ranges: [] } as unknown as LocalRecordingOut;
  }

  async putChunk(id: string, index: number, data: Blob, sha: string) {
    this.maybeFail();
    this.chunks.push({ id, index, size: data.size, sha });
  }

  async complete(_id: string, body: LocalRecordingComplete) {
    this.maybeFail();
    this.completed.push(body);
  }

  async list() {
    return [];
  }

  private maybeFail() {
    const next = this.failures.shift();
    if (next) throw next;
  }
}

/** Замена navigator.locks: блокировки общие для всех «вкладок» теста; ждать занятую блокировку не умеет. */
export class FakeLocks implements LockApi {
  readonly held = new Set<string>();

  async request(
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: unknown) => unknown,
  ): Promise<unknown> {
    await Promise.resolve();
    if (this.held.has(name)) {
      if (options.ifAvailable) return callback(null);
      throw new Error("FakeLocks: waiting for a busy lock is not supported");
    }
    this.held.add(name);
    try {
      return await callback({ name });
    } finally {
      this.held.delete(name);
    }
  }
}
