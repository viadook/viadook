import type { ChunkStore, RecordingJournal } from "./chunk-store";
import type { ClockSample } from "./clock-sync";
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
  private disposed = false;

  constructor(private readonly options: RecordingManagerOptions) {
    this.uploader = new Uploader({
      store: options.store,
      transport: options.transport,
      canUploadLive: options.canUploadLive,
      onProgress: options.onProgress,
      sleep: options.sleep,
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

  /** Записи, оставшиеся от закрытой вкладки: ставим в очередь на отправку (они уже остановлены). */
  async resumeLeftovers(): Promise<number> {
    const journals = await this.options.store.listJournals(this.options.scope);
    let count = 0;
    for (const journal of journals) {
      // Закрыли страницу, пока читали журналы: докачка достанется следующему менеджеру
      if (this.disposed) break;
      if ([...this.active.values()].some((a) => a.journal.localId === journal.localId)) continue;
      if (journal.chunkCount === null) {
        // Вкладка закрылась посреди записи: закрываем её по тому, что успело сохраниться
        if (journal.chunksWritten === 0) {
          await this.options.store.dropRecording(journal.localId);
          continue;
        }
        journal.chunkCount = journal.chunksWritten;
      }
      this.uploader.close(journal);
      count++;
    }
    return count;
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
  }
}
