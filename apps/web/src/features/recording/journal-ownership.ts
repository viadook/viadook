import type { ChunkStore, RecordingJournal } from "./chunk-store";

/**
 * Кто сейчас ведёт журнал записи. Одну запись на устройстве может видеть несколько вкладок одного `scope`
 * (комната и страница результатов, две вкладки респондента); докачивать можно только брошенные журналы,
 * иначе вторая вкладка закроет запись, которая ещё идёт в первой.
 */
export interface JournalOwnership {
  /**
   * Забрать журнал себе. false — им владеет другая живая вкладка. Повторный вызов с новой копией журнала
   * (прочитанной после захвата) заменяет объект, который держится за этой вкладкой.
   */
  claim(journal: RecordingJournal): Promise<boolean>;
  /** Журнал закончен или удалён, владеть им больше не нужно. */
  release(localId: string): void;
  /** Менеджер закрывается: отпустить всё, что держали. */
  dispose(): void;
}

/** То, что нужно от `navigator.locks` (в тестах подменяется). */
export interface LockApi {
  request(
    name: string,
    options: { mode?: "exclusive"; ifAvailable?: boolean },
    callback: (lock: unknown) => unknown,
  ): Promise<unknown>;
}

export interface OwnershipOptions {
  store: ChunkStore;
  scope: string;
  /** Web Locks; `null` — принудительно запасной путь; не задано — `navigator.locks`, если он есть. */
  locks?: LockApi | null;
  now?: () => number;
  newId?: () => string;
  /** Как часто вкладка подтверждает, что жива (запасной путь). */
  heartbeatMs?: number;
  /** Сколько без подтверждения журнал считается брошенным (запасной путь). */
  aliveMs?: number;
}

export const HEARTBEAT_MS = 10_000;
export const ALIVE_MS = 30_000;

/**
 * Эксклюзивная блокировка на журнал, пока вкладка им владеет: закрытая или упавшая вкладка теряет её сама,
 * и журнал можно забрать. Если блокировку выдать не удалось (ошибка API), считаем журнал свободным:
 * потерять запись хуже, чем изредка закрыть чужую.
 */
class WebLockOwnership implements JournalOwnership {
  private readonly held = new Map<string, () => void>();

  constructor(
    private readonly locks: LockApi,
    private readonly scope: string,
  ) {}

  claim(journal: RecordingJournal): Promise<boolean> {
    const id = journal.localId;
    if (this.held.has(id)) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      this.locks
        .request(
          `viadook-recording:${this.scope}:${id}`,
          { mode: "exclusive", ifAvailable: true },
          (lock) => {
            if (!lock) {
              resolve(false);
              return undefined;
            }
            // Блокировка держится, пока не завершится этот промис
            return new Promise<void>((release) => {
              this.held.set(id, release);
              resolve(true);
            });
          },
        )
        .catch(() => resolve(true));
    });
  }

  release(localId: string): void {
    this.held.get(localId)?.();
    this.held.delete(localId);
  }

  dispose(): void {
    for (const release of this.held.values()) release();
    this.held.clear();
  }
}

/**
 * Запасной путь без Web Locks: владелец и время его последнего подтверждения лежат в самом журнале.
 * Брошенным считается журнал, который не подтверждали дольше `aliveMs`. Проверка и запись не атомарны,
 * поэтому две вкладки, открытые в одну секунду, могут обе отказаться: тогда журнал заберёт следующее открытие.
 */
class HeartbeatOwnership implements JournalOwnership {
  private readonly owned = new Map<string, RecordingJournal>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly ownerId: string;
  private readonly now: () => number;
  private readonly heartbeatMs: number;
  private readonly aliveMs: number;

  constructor(private readonly options: OwnershipOptions) {
    this.ownerId = options.newId?.() ?? crypto.randomUUID();
    this.now = options.now ?? Date.now;
    this.heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
    this.aliveMs = options.aliveMs ?? ALIVE_MS;
  }

  async claim(journal: RecordingJournal): Promise<boolean> {
    const foreign = journal.ownerId !== undefined && journal.ownerId !== this.ownerId;
    if (foreign && this.now() - (journal.heartbeatAtMs ?? 0) < this.aliveMs) return false;
    this.owned.set(journal.localId, journal);
    this.ensureTimer();
    await this.stamp(journal, this.now());
    return true;
  }

  release(localId: string): void {
    // До удаления журнала: иначе подтверждение могло бы вернуть его в хранилище
    this.owned.delete(localId);
    if (this.owned.size === 0) this.stopTimer();
  }

  dispose(): void {
    // Не заставляем следующий менеджер этой же страницы ждать, пока наше подтверждение «протухнет»
    for (const journal of this.owned.values()) void this.stamp(journal, null);
    this.owned.clear();
    this.stopTimer();
  }

  /** `at` — время подтверждения; null — владелец уходит, журнал свободен. */
  private async stamp(journal: RecordingJournal, at: number | null): Promise<void> {
    if (at === null) {
      delete journal.ownerId;
      delete journal.heartbeatAtMs;
    } else {
      journal.ownerId = this.ownerId;
      journal.heartbeatAtMs = at;
    }
    try {
      await this.options.store.saveJournal(journal);
    } catch {
      // Отметка не записалась: журнал сохранится при следующем куске
    }
  }

  private ensureTimer(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      for (const journal of this.owned.values()) void this.stamp(journal, this.now());
    }, this.heartbeatMs);
  }

  private stopTimer(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}

export function createOwnership(options: OwnershipOptions): JournalOwnership {
  const locks =
    options.locks === undefined
      ? typeof navigator !== "undefined"
        ? (navigator.locks as LockApi | undefined)
        : undefined
      : options.locks;
  return locks ? new WebLockOwnership(locks, options.scope) : new HeartbeatOwnership(options);
}
