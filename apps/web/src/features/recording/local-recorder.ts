import { deviceNowMs } from "./clock-sync";

export type MediaKind = "video" | "audio";

/** Размер куска по времени: ошибка потеряет не больше этого, а запросы остаются крупными. */
export const TIMESLICE_MS = 4000;

const VIDEO_WITH_AUDIO = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
  "video/mp4",
];
const VIDEO_ONLY = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"];
const AUDIO = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];

/** Формат записи, который умеет браузер; null — записывать на устройстве нечем. */
export function pickMimeType(
  isSupported: (mimeType: string) => boolean,
  kind: MediaKind,
  withAudio: boolean,
): string | null {
  const candidates = kind === "audio" ? AUDIO : withAudio ? VIDEO_WITH_AUDIO : VIDEO_ONLY;
  return candidates.find((mime) => isSupported(mime)) ?? null;
}

/** Битрейты выше, чем у передачи в комнату: канал не ограничивает файл на устройстве. */
export function bitrateFor(source: string): number {
  if (source === "microphone") return 64_000;
  return source === "screen" ? 2_500_000 : 3_000_000;
}

export interface RecordedChunk {
  index: number;
  data: Blob;
}

export interface RecorderResult {
  chunkCount: number;
  totalBytes: number;
  durationMs: number;
}

export interface ChunkRecorderOptions {
  stream: MediaStream;
  mimeType: string;
  bitsPerSecond: number;
  /** Вызывается по порядку для каждого куска; рекордер дожидается его завершения при остановке. */
  onChunk: (chunk: RecordedChunk) => Promise<void> | void;
  onError?: (error: unknown) => void;
  /** Запись остановилась сама (дорожки закончились), не по вызову stop(). */
  onEnded?: () => void;
  recorderFactory?: (stream: MediaStream, options: MediaRecorderOptions) => MediaRecorder;
  now?: () => number;
}

/**
 * Запись потока в куски по `TIMESLICE_MS`. Куски WebM склеиваются простым соединением, поэтому
 * сервер собирает файл без перекодирования. Номера кусков выдаются в порядке событий браузера.
 */
export class ChunkRecorder {
  private recorder: MediaRecorder | null = null;
  private index = 0;
  private totalBytes = 0;
  private writes: Promise<void> = Promise.resolve();
  private startedAtMs = 0;
  private stoppedByCaller = false;
  private readonly now: () => number;
  private done: Promise<RecorderResult> | null = null;

  constructor(private readonly options: ChunkRecorderOptions) {
    this.now = options.now ?? deviceNowMs;
  }

  /** Начинает запись; возвращает момент старта по часам устройства (Unix, мс). */
  start(): number {
    const { stream, mimeType, bitsPerSecond } = this.options;
    const factory = this.options.recorderFactory ?? ((s, o) => new MediaRecorder(s, o));
    const recorder = factory(stream, {
      mimeType,
      videoBitsPerSecond: bitsPerSecond,
      audioBitsPerSecond: 64_000,
    });
    this.recorder = recorder;
    this.startedAtMs = this.now();
    this.done = new Promise<RecorderResult>((resolve) => {
      recorder.onstart = () => {
        // Момент, когда браузер действительно начал писать, точнее момента вызова
        this.startedAtMs = this.now();
      };
      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data.size === 0) return;
        const chunk = { index: this.index++, data: event.data };
        this.totalBytes += event.data.size;
        this.writes = this.writes
          .then(() => this.options.onChunk(chunk))
          .catch((error) => this.options.onError?.(error));
      };
      recorder.onerror = (event: Event) => this.options.onError?.((event as ErrorEvent).error ?? event);
      recorder.onstop = () => {
        const endedAtMs = this.now();
        void this.writes.then(() => {
          resolve({
            chunkCount: this.index,
            totalBytes: this.totalBytes,
            durationMs: Math.max(0, endedAtMs - this.startedAtMs),
          });
          if (!this.stoppedByCaller) this.options.onEnded?.();
        });
      };
    });
    recorder.start(TIMESLICE_MS);
    return this.startedAtMs;
  }

  get startedAt(): number {
    return this.startedAtMs;
  }

  get active(): boolean {
    return this.recorder?.state === "recording";
  }

  /** Останавливает запись и дожидается сохранения последнего куска. */
  async stop(): Promise<RecorderResult> {
    this.stoppedByCaller = true;
    const recorder = this.recorder;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    if (!this.done) return { chunkCount: 0, totalBytes: 0, durationMs: 0 };
    return this.done;
  }
}
