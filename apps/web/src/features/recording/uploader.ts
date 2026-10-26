import type { LocalRecordingComplete, LocalRecordingIn, LocalRecordingOut } from "@/api/generated/types.gen";
import { ApiError } from "@/lib/api";
import type { ChunkStore, RecordingJournal } from "./chunk-store";

/** Что нужно от сервера для загрузки; у респондента и интервьюера адреса и авторизация разные. */
export interface UploadTransport {
  start(body: LocalRecordingIn): Promise<LocalRecordingOut>;
  putChunk(recordingId: string, index: number, data: Blob, sha256: string): Promise<void>;
  complete(recordingId: string, body: LocalRecordingComplete): Promise<void>;
  /** Записи этого участника на сервере: по ним узнаём, какие куски уже приняты. */
  list(): Promise<LocalRecordingOut[]>;
}

export interface UploadProgress {
  /** Записей, которые ещё не отданы серверу целиком. */
  recordings: number;
  pendingBytes: number;
  uploadedBytes: number;
  /** Загрузка остановлена ошибкой, которая сама не пройдёт (сессия недействительна, окно загрузки закрыто). */
  blocked: boolean;
}

export interface UploaderOptions {
  store: ChunkStore;
  transport: UploadTransport;
  /** Можно ли отправлять во время интервью (канал свободен): иначе куски копятся на устройстве. */
  canUploadLive?: () => boolean;
  onProgress?: (progress: UploadProgress) => void;
  /** Пауза перед повтором после сбоя; в тестах подменяется. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  /** Запись отдана серверу целиком или отброшена: журнал вот-вот удалится с устройства. */
  onFinished?: (localId: string) => void;
}

const BACKOFF_START_MS = 1000;
const BACKOFF_MAX_MS = 30_000;
const LIVE_RECHECK_MS = 2000;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function sha256Hex(data: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await data.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Записи на сервере нет, она закрыта или окно загрузки вышло (404/409/410): от неё отказываемся. Любая другая
 * ошибка (в том числе прочие 4xx) оставляет куски на устройстве и повторяется с задержкой: удалить их — потерять навсегда.
 */
function isGone(error: unknown): boolean {
  return error instanceof ApiError && [404, 409, 410].includes(error.status);
}

/**
 * Последовательная отправка кусков с повторами и докачкой. Принятый кусок удаляется с устройства:
 * здесь хранится только то, что сервер ещё не получил. Все запросы идемпотентны (номер куска + SHA-256).
 */
export class Uploader {
  private readonly journals = new Map<string, RecordingJournal>();
  private readonly closed = new Set<string>();
  private readonly dropped = new Set<string>();
  private running: Promise<void> | null = null;
  private flushing = false;
  private blocked = false;
  private stopped = false;
  /** Загрузчик закрыт навсегда (уход со страницы): ни kick(), ни flush() его не оживят. */
  private disposed = false;
  private wake: (() => void) | null = null;
  private lastProgress = "";
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(private readonly options: UploaderOptions) {
    this.sleep = options.sleep ?? defaultSleep;
    this.random = options.random ?? Math.random;
  }

  /** Новая запись с устройства: куски сохраняет рекордер, здесь она ставится в очередь. */
  add(journal: RecordingJournal): void {
    this.journals.set(journal.localId, journal);
    // Сразу: недосланное после перезагрузки страницы должно быть видно до первой отправки
    this.emit();
    this.kick();
  }

  /** Запись уже в очереди этого загрузчика. */
  has(localId: string): boolean {
    return this.journals.has(localId);
  }

  /** Запись остановлена: известно число кусков и длительность, можно завершать. */
  close(journal: RecordingJournal): void {
    this.journals.set(journal.localId, journal);
    this.closed.add(journal.localId);
    this.emit();
    this.kick();
  }

  /** Запись оказалась пустой: убираем из очереди. */
  discard(localId: string): void {
    this.journals.delete(localId);
    this.closed.delete(localId);
    this.dropped.add(localId);
  }

  /** Куски записаны на устройстве — можно отправлять. */
  notify(): void {
    this.kick();
  }

  /** Интервью закончилось (или страница закрывается): отправляем всё без оглядки на канал. */
  flush(): void {
    this.flushing = true;
    this.blocked = false;
    this.kick();
  }

  /** Продолжить после остановки по ошибке (например, вернулась сессия). */
  retry(): void {
    this.blocked = false;
    this.kick();
  }

  stop(): void {
    this.stopped = true;
    this.wake?.();
  }

  /** Окончательная остановка: дальше загрузчик ничего не отправляет и не сообщает о ходе. */
  dispose(): void {
    this.disposed = true;
    this.stop();
  }

  /** Ждёт, пока всё записанное не будет отдано серверу или загрузка не заблокируется. */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  snapshot(): UploadProgress {
    let pendingBytes = 0;
    let uploadedBytes = 0;
    for (const journal of this.journals.values()) {
      pendingBytes += Math.max(0, journal.totalBytes - journal.uploadedBytes);
      uploadedBytes += journal.uploadedBytes;
    }
    return { recordings: this.journals.size, pendingBytes, uploadedBytes, blocked: this.blocked };
  }

  private emit(): void {
    // Закрытый загрузчик не должен перебивать ход загрузки того, кто пришёл ему на смену
    if (this.disposed) return;
    const progress = this.snapshot();
    const key = JSON.stringify(progress);
    if (key === this.lastProgress) return;
    this.lastProgress = key;
    this.options.onProgress?.(progress);
  }

  private kick(): void {
    if (this.disposed) return;
    this.stopped = false;
    this.wake?.();
    if (this.running) return;
    this.running = this.loop().finally(() => {
      this.running = null;
    });
  }

  private async nap(ms: number): Promise<void> {
    await Promise.race([this.sleep(ms), new Promise<void>((resolve) => (this.wake = resolve))]);
    this.wake = null;
  }

  private async loop(): Promise<void> {
    let delay = BACKOFF_START_MS;
    while (!this.stopped && !this.blocked) {
      let progressed = false;
      let waiting = false;
      for (const journal of [...this.journals.values()]) {
        if (this.dropped.has(journal.localId)) continue;
        try {
          const outcome = await this.step(journal);
          if (outcome === "progress") progressed = true;
          if (outcome === "wait") waiting = true;
        } catch (error) {
          if (error instanceof ApiError && error.status === 401) {
            this.blocked = true;
            continue;
          }
          if (isGone(error)) {
            await this.abandon(journal);
            continue;
          }
          waiting = true;
          delay = Math.min(delay * 2, BACKOFF_MAX_MS);
          await this.nap(delay * (0.5 + this.random() / 2));
        }
      }
      this.emit();
      if (progressed) {
        delay = BACKOFF_START_MS;
        continue;
      }
      const unfinished = [...this.journals.keys()].some((id) => !this.dropped.has(id));
      if (!unfinished) return;
      if (waiting) {
        await this.nap(LIVE_RECHECK_MS);
        continue;
      }
      // Всё отправлено, идёт запись: ждём новых кусков.
      await this.nap(LIVE_RECHECK_MS * 5);
    }
    this.emit();
  }

  /** Один шаг для одной записи. */
  private async step(journal: RecordingJournal): Promise<"progress" | "wait" | "idle"> {
    const { store, transport } = this.options;
    if (!this.flushing && this.options.canUploadLive && !this.options.canUploadLive()) {
      const pending = await store.pendingIndexes(journal.localId);
      return pending.length > 0 ? "wait" : "idle";
    }
    if (journal.serverId === null) {
      // Пока нет ни одного куска, записи на сервере не заводим: пустая запись там только мусор
      if ((await store.pendingIndexes(journal.localId)).length === 0) return "idle";
      const created = await transport.start({
        source: journal.source as LocalRecordingIn["source"],
        mime_type: journal.mimeType,
        has_sync_audio: journal.hasSyncAudio,
        started_at_ms: journal.startedAtMs,
        clock_offset_ms: journal.clockOffsetMs,
        clock_rtt_ms: journal.clockRttMs,
      });
      journal.serverId = created.id;
      await store.saveJournal(journal);
    }
    const serverId = journal.serverId;
    if (serverId === null) return "idle";
    const pending = await store.pendingIndexes(journal.localId);
    let sent = false;
    for (const index of pending) {
      if (this.stopped) break;
      const data = await store.getChunk(journal.localId, index);
      if (data === null) continue;
      await transport.putChunk(serverId, index, data, await sha256Hex(data));
      await store.dropChunk(journal.localId, index);
      journal.uploadedBytes += data.size;
      await store.saveJournal(journal);
      sent = true;
      this.emit();
      if (!this.flushing && this.options.canUploadLive && !this.options.canUploadLive()) break;
    }
    if (sent) return "progress";
    const left = await store.pendingIndexes(journal.localId);
    if (left.length > 0) return "wait";
    if (this.closed.has(journal.localId) && journal.chunkCount !== null) {
      await transport.complete(serverId, {
        chunk_count: journal.chunkCount,
        total_bytes: journal.totalBytes,
        duration_ms: Math.round(journal.durationMs ?? 0),
      });
      await this.finish(journal);
      return "progress";
    }
    return "idle";
  }

  private async finish(journal: RecordingJournal): Promise<void> {
    this.options.onFinished?.(journal.localId);
    this.dropped.add(journal.localId);
    this.journals.delete(journal.localId);
    this.closed.delete(journal.localId);
    await this.options.store.dropRecording(journal.localId);
  }

  private async abandon(journal: RecordingJournal): Promise<void> {
    console.warn(`Запись ${journal.source} не принята сервером, она удалена с устройства`);
    await this.finish(journal);
  }
}
