/**
 * Хранилище записи на устройстве: куски лежат здесь, пока сервер их не принял, и переживают
 * закрытие вкладки (IndexedDB). Если IndexedDB недоступна (приватный режим, запрет), работаем в памяти:
 * запись всё равно уходит на сервер, но при падении вкладки непринятые куски пропадут.
 */
export interface RecordingJournal {
  localId: string;
  /** Чья запись (ссылка респондента или интервью): чужие записи на этом устройстве не трогаем. */
  scope: string;
  source: string;
  mimeType: string;
  hasSyncAudio: boolean;
  startedAtMs: number;
  clockOffsetMs: number | null;
  clockRttMs: number | null;
  /** Номер записи на сервере; null, пока запись там не создана. */
  serverId: string | null;
  /** Известно после остановки: сколько кусков записано всего. */
  chunkCount: number | null;
  /** Сколько кусков уже записано на устройство; по нему закрывается запись, прерванная закрытием вкладки. */
  chunksWritten: number;
  totalBytes: number;
  durationMs: number | null;
  /** Сколько байт сервер уже принял (для показа хода загрузки). */
  uploadedBytes: number;
  /** Запасной путь без Web Locks (journal-ownership.ts): какая вкладка ведёт журнал и когда подтвердила это (Unix, мс). */
  ownerId?: string;
  heartbeatAtMs?: number;
}

export interface ChunkStore {
  saveJournal(journal: RecordingJournal): Promise<void>;
  listJournals(scope: string): Promise<RecordingJournal[]>;
  putChunk(localId: string, index: number, data: Blob): Promise<void>;
  getChunk(localId: string, index: number): Promise<Blob | null>;
  /** Номера кусков, ещё не принятых сервером, по возрастанию. */
  pendingIndexes(localId: string): Promise<number[]>;
  dropChunk(localId: string, index: number): Promise<void>;
  dropRecording(localId: string): Promise<void>;
}

export class MemoryChunkStore implements ChunkStore {
  private readonly journals = new Map<string, RecordingJournal>();
  private readonly chunks = new Map<string, Map<number, Blob>>();

  async saveJournal(journal: RecordingJournal): Promise<void> {
    this.journals.set(journal.localId, { ...journal });
  }

  async listJournals(scope: string): Promise<RecordingJournal[]> {
    return [...this.journals.values()].filter((j) => j.scope === scope).map((j) => ({ ...j }));
  }

  async putChunk(localId: string, index: number, data: Blob): Promise<void> {
    const bucket = this.chunks.get(localId) ?? new Map<number, Blob>();
    bucket.set(index, data);
    this.chunks.set(localId, bucket);
  }

  async getChunk(localId: string, index: number): Promise<Blob | null> {
    return this.chunks.get(localId)?.get(index) ?? null;
  }

  async pendingIndexes(localId: string): Promise<number[]> {
    return [...(this.chunks.get(localId)?.keys() ?? [])].sort((a, b) => a - b);
  }

  async dropChunk(localId: string, index: number): Promise<void> {
    this.chunks.get(localId)?.delete(index);
  }

  async dropRecording(localId: string): Promise<void> {
    this.journals.delete(localId);
    this.chunks.delete(localId);
  }
}

const DB_NAME = "viadook-recordings";
const DB_VERSION = 1;
const JOURNALS = "journals";
const CHUNKS = "chunks";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export class IndexedDbChunkStore implements ChunkStore {
  private constructor(private readonly db: IDBDatabase) {}

  static open(factory: IDBFactory = indexedDB): Promise<IndexedDbChunkStore> {
    return new Promise((resolve, reject) => {
      const req = factory.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore(JOURNALS, { keyPath: "localId" });
        db.createObjectStore(CHUNKS, { keyPath: ["localId", "index"] });
      };
      req.onsuccess = () => resolve(new IndexedDbChunkStore(req.result));
      req.onerror = () => reject(req.error ?? new Error("IndexedDB is unavailable"));
      req.onblocked = () => reject(new Error("IndexedDB is blocked"));
    });
  }

  async saveJournal(journal: RecordingJournal): Promise<void> {
    const tx = this.db.transaction(JOURNALS, "readwrite");
    tx.objectStore(JOURNALS).put(journal);
    await finished(tx);
  }

  async listJournals(scope: string): Promise<RecordingJournal[]> {
    const all = await request(this.db.transaction(JOURNALS).objectStore(JOURNALS).getAll());
    return (all as RecordingJournal[]).filter((j) => j.scope === scope);
  }

  async putChunk(localId: string, index: number, data: Blob): Promise<void> {
    const tx = this.db.transaction(CHUNKS, "readwrite");
    tx.objectStore(CHUNKS).put({ localId, index, data });
    await finished(tx);
  }

  async getChunk(localId: string, index: number): Promise<Blob | null> {
    const row = await request(this.db.transaction(CHUNKS).objectStore(CHUNKS).get([localId, index]));
    return (row as { data: Blob } | undefined)?.data ?? null;
  }

  async pendingIndexes(localId: string): Promise<number[]> {
    const range = IDBKeyRange.bound([localId, 0], [localId, Number.MAX_SAFE_INTEGER]);
    const keys = await request(this.db.transaction(CHUNKS).objectStore(CHUNKS).getAllKeys(range));
    return (keys as [string, number][]).map((key) => key[1]).sort((a, b) => a - b);
  }

  async dropChunk(localId: string, index: number): Promise<void> {
    const tx = this.db.transaction(CHUNKS, "readwrite");
    tx.objectStore(CHUNKS).delete([localId, index]);
    await finished(tx);
  }

  async dropRecording(localId: string): Promise<void> {
    const tx = this.db.transaction([JOURNALS, CHUNKS], "readwrite");
    tx.objectStore(JOURNALS).delete(localId);
    tx.objectStore(CHUNKS).delete(IDBKeyRange.bound([localId, 0], [localId, Number.MAX_SAFE_INTEGER]));
    await finished(tx);
  }
}

/** IndexedDB, если она работает; иначе память. */
export async function openChunkStore(): Promise<ChunkStore> {
  try {
    if (typeof indexedDB === "undefined") return new MemoryChunkStore();
    return await IndexedDbChunkStore.open();
  } catch {
    return new MemoryChunkStore();
  }
}
