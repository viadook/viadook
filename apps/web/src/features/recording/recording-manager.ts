import type { ChunkStore, RecordingJournal } from "./chunk-store";
import type { ClockSample } from "./clock-sync";
import { createOwnership, type JournalOwnership, type LockApi } from "./journal-ownership";
import {
  bitrateFor,
  ChunkRecorder,
  type ChunkRecorderOptions,
  pickMimeType,
  TIMESLICE_MS,
} from "./local-recorder";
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

/** Состояние сегмента, общее для рекордера и менеджера. */
interface Segment {
  /** Кусок не записался на устройство: сегмент закрывается по уже записанному. */
  lost: boolean;
}

interface Active {
  recorder: ChunkRecorder;
  journal: RecordingJournal;
  segment: Segment;
  /** Источник целиком: нужен, чтобы продолжить запись новым сегментом после потери куска. */
  input: SourceStream;
}

const supports = (mime: string) =>
  typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(mime);

/** Запись нескольких источников на устройстве и отправка кусков на сервер. */
export class RecordingManager {
  private readonly active = new Map<string, Active>();
  /** Источники, у которых сегмент закрыт из-за потерянного куска и идёт переход на новый. */
  private readonly restarts = new Set<string>();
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
    const segment: Segment = { lost: false };
    const recorder = new ChunkRecorder({
      stream: input.stream,
      mimeType,
      bitsPerSecond: bitrateFor(input.source),
      recorderFactory: this.options.recorderFactory,
      now: this.options.now,
      onChunk: async ({ index, data }) => {
        // После потерянного куска продолжение бесполезно: сервер собирает только непрерывное начало
        if (segment.lost) return;
        if (input.source === "screen" && index === 0) {
          // У экрана нет звуковой опоры. Первый кадр может прийти заметно позже вызова start().
          journal.startedAtMs = recorder.startedAt + (journal.clockOffsetMs ?? 0);
        }
        try {
          await store.putChunk(localId, index, data);
        } catch (error) {
          // Не записалось (кончилось место): закрываем сегмент по тому, что уже лежит на устройстве, и пишем дальше новым
          segment.lost = true;
          this.options.onError?.(error);
          void this.rollOver(input.source, segment);
          return;
        }
        journal.totalBytes += data.size;
        journal.chunksWritten = index + 1;
        try {
          await store.saveJournal(journal);
        } catch (error) {
          // Кусок на устройстве есть, журнал обновится со следующим
          this.options.onError?.(error);
        }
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
    this.active.set(input.source, { recorder, journal, segment, input });
    return true;
  }

  /** Останавливает источник; запись закрывается, когда принят последний кусок. */
  async stop(source: string): Promise<void> {
    this.restarts.delete(source);
    await this.finish(source);
  }

  async stopAll(): Promise<void> {
    this.restarts.clear();
    await Promise.all([...this.active.keys()].map((source) => this.finish(source)));
  }

  /** Кусок потерян: закрываем сегмент по записанному и продолжаем новым, пока не вызвали stop(). */
  private async rollOver(source: string, segment: Segment): Promise<void> {
    if (this.active.get(source)?.segment !== segment) return;
    this.restarts.add(source);
    await this.finish(source);
  }

  private async finish(source: string): Promise<void> {
    const entry = this.active.get(source);
    if (!entry) return;
    this.active.delete(source);
    const result = await entry.recorder.stop();
    const { journal, segment, input } = entry;
    // Закрываем по тому, что реально записано на устройство: номера потерянных кусков серверу не нужны
    if (journal.chunksWritten === 0) {
      // Ничего не записано: на сервере записи нет, закрывать нечего
      this.ownership.release(journal.localId);
      await this.options.store.dropRecording(journal.localId);
      this.uploader.discard(journal.localId);
    } else {
      journal.chunkCount = journal.chunksWritten;
      journal.durationMs = segment.lost
        ? Math.min(result.durationMs, journal.chunksWritten * TIMESLICE_MS)
        : result.durationMs;
      await this.options.store.saveJournal(journal);
      this.uploader.close(journal);
    }
    // Новый сегмент: только если в этом что-то записалось (иначе место на устройстве кончилось совсем) и источник свободен
    const again =
      this.restarts.delete(source) && !this.disposed && journal.chunksWritten > 0 && !this.active.has(source);
    if (again) await this.start(input);
    else input.release?.();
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
