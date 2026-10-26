import type { ChunkStore, RecordingJournal } from "./chunk-store";
import type { ClockSample } from "./clock-sync";
import { createOwnership, type JournalOwnership, type LockApi } from "./journal-ownership";
import { bitrateFor, ChunkRecorder, type ChunkRecorderOptions, pickMimeType } from "./local-recorder";
import { Uploader, type UploadProgress, type UploadTransport } from "./uploader";

export interface SourceStream {
  /** Источник интервью: camera | microphone | screen. */
  source: string;
  /** Видео (камера, экран) или только звук. */
  kind: "video" | "audio";
  stream: MediaStream;
  /** В потоке есть звук микрофона для точного совмещения со шкалой сервера. */
  hasSyncAudio: boolean;
  /** Освободить клоны дорожек, когда запись закончена. */
  release?: () => void;
}

export interface RecordingManagerOptions {
  store: ChunkStore;
  transport: UploadTransport;
  /** Чья запись; по нему докачиваем оставшееся после закрытой вкладки. */
  scope: string;
  isTypeSupported?: (mimeType: string) => boolean;
  /** Последняя оценка сдвига часов; обновляется снаружи. */
  clock?: () => ClockSample | null;
  canUploadLive?: () => boolean;
  onProgress?: (progress: UploadProgress) => void;
  onError?: (error: unknown) => void;
  recorderFactory?: ChunkRecorderOptions["recorderFactory"];
  now?: () => number;
  newId?: () => string;
  sleep?: (ms: number) => Promise<void>;
  /** Web Locks для владения журналами; не задано — `navigator.locks`, `null` — запасной путь без них. */
  locks?: LockApi | null;
  /** Часы подтверждений владения на запасном пути (не путать с `now`, часами записи). */
  ownerNow?: () => number;
}

interface Active {
  recorder: ChunkRecorder;
  journal: RecordingJournal;
  release?: () => void;
}

const supports = (mime: string) =>
  typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(mime);

/** Запись нескольких источников на устройстве и отправка кусков на сервер. */
export class RecordingManager {
  private readonly active = new Map<string, Active>();
  private readonly uploader: Uploader;
  private readonly ownership: JournalOwnership;
  private disposed = false;

  constructor(private readonly options: RecordingManagerOptions) {
    this.ownership = createOwnership({
      store: options.store,
      scope: options.scope,
      locks: options.locks,
      now: options.ownerNow,
    });
    this.uploader = new Uploader({
      store: options.store,
      transport: options.transport,
      canUploadLive: options.canUploadLive,
      onProgress: options.onProgress,
      sleep: options.sleep,
      onFinished: (localId) => this.ownership.release(localId),
    });
  }

  /** Есть ли чем писать на этом устройстве (браузер умеет MediaRecorder и подходящий формат). */
  static canRecord(isTypeSupported: (mime: string) => boolean = supports): boolean {
    return pickMimeType(isTypeSupported, "audio", false) !== null;
  }

  isRecording(source: string): boolean {
    return this.active.get(source)?.recorder.active === true;
  }

  /** В текущем сегменте источника есть звук микрофона (у камеры — клон микрофона для совмещения). */
  hasSyncAudio(source: string): boolean {
    return this.active.get(source)?.journal.hasSyncAudio === true;
  }

  /** Начинает запись источника. false — формат не поддерживается или источник уже пишется. */
  async start(input: SourceStream): Promise<boolean> {
    if (this.disposed) {
      input.release?.();
      return false;
    }
    if (this.isRecording(input.source)) return false;
    const mimeType = pickMimeType(this.options.isTypeSupported ?? supports, input.kind, input.hasSyncAudio);
    if (mimeType === null) {
      input.release?.();
      return false;
    }
    const localId = this.options.newId?.() ?? crypto.randomUUID();
    const store = this.options.store;
    const journal: RecordingJournal = {
      localId,
      scope: this.options.scope,
      source: input.source,
      mimeType,
      hasSyncAudio: input.hasSyncAudio || input.source === "microphone",
      startedAtMs: 0,
      clockOffsetMs: null,
      clockRttMs: null,
      serverId: null,
      chunkCount: null,
      chunksWritten: 0,
      totalBytes: 0,
      durationMs: null,
      uploadedBytes: 0,
    };
    const recorder = new ChunkRecorder({
      stream: input.stream,
      mimeType,
      bitsPerSecond: bitrateFor(input.source),
      recorderFactory: this.options.recorderFactory,
      now: this.options.now,
      onChunk: async ({ index, data }) => {
        await store.putChunk(localId, index, data);
        journal.totalBytes += data.size;
        journal.chunksWritten = index + 1;
        await store.saveJournal(journal);
        this.uploader.notify();
      },
      onError: (error) => this.options.onError?.(error),
      onEnded: () => void this.finish(input.source),
    });
    const startedAt = recorder.start();
    const clock = this.options.clock?.() ?? null;
    journal.startedAtMs = startedAt + (clock?.offsetMs ?? 0);
    journal.clockOffsetMs = clock?.offsetMs ?? null;
    journal.clockRttMs = clock?.rttMs ?? null;
    // Журнал новый, его никто не ведёт: владение лишь помечает его «живым» для других вкладок
    await this.ownership.claim(journal);
    await store.saveJournal(journal);
    this.uploader.add(journal);
    this.active.set(input.source, { recorder, journal, release: input.release });
    return true;
  }

  /** Останавливает источник; запись закрывается, когда принят последний кусок. */
  async stop(source: string): Promise<void> {
    await this.finish(source);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.active.keys()].map((source) => this.finish(source)));
  }

  private async finish(source: string): Promise<void> {
    const entry = this.active.get(source);
    if (!entry) return;
    this.active.delete(source);
    const result = await entry.recorder.stop();
    entry.release?.();
    const { journal } = entry;
    if (result.chunkCount === 0) {
      // Ничего не записано: на сервере записи нет, закрывать нечего
      this.ownership.release(journal.localId);
      await this.options.store.dropRecording(journal.localId);
      this.uploader.discard(journal.localId);
      return;
    }
    journal.chunkCount = result.chunkCount;
    journal.totalBytes = result.totalBytes;
    journal.durationMs = result.durationMs;
    await this.options.store.saveJournal(journal);
    this.uploader.close(journal);
  }

  /**
   * Записи, оставшиеся от закрытой вкладки: ставим в очередь на отправку (они уже остановлены).
   * Журналы, которые ведёт другая живая вкладка того же `scope`, не трогаем: запись в ней ещё идёт.
   */
  async resumeLeftovers(): Promise<number> {
    const { store, scope } = this.options;
    const claimed: string[] = [];
    for (const journal of await store.listJournals(scope)) {
      // Закрыли страницу, пока читали журналы: докачка достанется следующему менеджеру
      if (this.disposed) break;
      if (this.isOwn(journal.localId)) continue;
      if (await this.ownership.claim(journal)) claimed.push(journal.localId);
    }
    if (claimed.length === 0) return 0;
    // Пока забирали, прежний владелец мог дописать или закончить журнал: работаем с тем, что лежит сейчас
    const fresh = new Map((await store.listJournals(scope)).map((journal) => [journal.localId, journal]));
    let count = 0;
    for (const localId of claimed) {
      const journal = fresh.get(localId);
      if (!journal || this.disposed || !(await this.ownership.claim(journal))) {
        this.ownership.release(localId);
        continue;
      }
      if (journal.chunkCount === null) {
        // Вкладка закрылась посреди записи: закрываем её по тому, что успело сохраниться
        if (journal.chunksWritten === 0) {
          this.ownership.release(localId);
          await store.dropRecording(localId);
          continue;
        }
        journal.chunkCount = journal.chunksWritten;
      }
      this.uploader.close(journal);
      count++;
    }
    return count;
  }

  private isOwn(localId: string): boolean {
    return this.uploader.has(localId) || [...this.active.values()].some((a) => a.journal.localId === localId);
  }

  /** Интервью закончилось: сбрасываем всё накопленное на сервер на полной скорости. */
  flush(): void {
    this.uploader.flush();
  }

  retry(): void {
    this.uploader.retry();
  }

  idle(): Promise<void> {
    return this.uploader.idle();
  }

  progress(): UploadProgress {
    return this.uploader.snapshot();
  }

  dispose(): void {
    this.disposed = true;
    this.uploader.dispose();
    this.ownership.dispose();
  }
}
