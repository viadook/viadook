import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryChunkStore } from "./chunk-store";
import { createOwnership } from "./journal-ownership";
import { FakeLocks, journal } from "./test-helpers";

const tick = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

describe("владение журналом: Web Locks", () => {
  it("второй владелец не получает журнал, пока первый его держит", async () => {
    const store = new MemoryChunkStore();
    const locks = new FakeLocks();
    const a = createOwnership({ store, scope: "s", locks });
    const b = createOwnership({ store, scope: "s", locks });
    const j = journal();
    expect(await a.claim(j)).toBe(true);
    expect(await a.claim(j)).toBe(true);
    expect(await b.claim(j)).toBe(false);

    a.release(j.localId);
    await tick();
    expect(await b.claim(j)).toBe(true);
    b.dispose();
    await tick();
    expect(locks.held.size).toBe(0);
  });

  it("блокировка отдельная для каждого scope и журнала", async () => {
    const store = new MemoryChunkStore();
    const locks = new FakeLocks();
    const a = createOwnership({ store, scope: "s1", locks });
    const b = createOwnership({ store, scope: "s2", locks });
    expect(await a.claim(journal())).toBe(true);
    expect(await b.claim(journal())).toBe(true);
    expect(await a.claim(journal({ localId: "local-2" }))).toBe(true);
    expect(locks.held.size).toBe(3);
  });

  it("ошибка Web Locks не прячет журнал навсегда", async () => {
    const locks = { request: () => Promise.reject(new Error("SecurityError")) };
    const ownership = createOwnership({ store: new MemoryChunkStore(), scope: "s", locks });
    expect(await ownership.claim(journal())).toBe(true);
  });

  describe("navigator.locks по умолчанию", () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "locks");
    afterEach(() => {
      if (original) Object.defineProperty(navigator, "locks", original);
      else Reflect.deleteProperty(navigator, "locks");
    });

    it("берёт navigator.locks, если он есть", async () => {
      const locks = new FakeLocks();
      Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
      const store = new MemoryChunkStore();
      const a = createOwnership({ store, scope: "s" });
      const b = createOwnership({ store, scope: "s" });
      expect(await a.claim(journal())).toBe(true);
      expect(await b.claim(journal())).toBe(false);
      expect(locks.held.size).toBe(1);
    });
  });
});

describe("владение журналом: запасной путь без Web Locks", () => {
  let now = 1_000;
  const store = new MemoryChunkStore();
  const mk = (id: string) =>
    createOwnership({
      store,
      scope: "s",
      locks: null,
      now: () => now,
      newId: () => id,
      heartbeatMs: 1_000,
      aliveMs: 3_000,
    });
  const stored = async () => {
    const [found] = await store.listJournals("s");
    if (!found) throw new Error("журнала нет в хранилище");
    return found;
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    now = 1_000;
    await store.dropRecording("local-1");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("отмечает журнал и не отдаёт его другому, пока отметки свежие", async () => {
    const a = mk("A");
    const b = mk("B");
    const j = journal();
    await store.saveJournal(j);
    expect(await a.claim(j)).toBe(true);
    expect(await stored()).toMatchObject({ ownerId: "A", heartbeatAtMs: 1_000 });
    expect(await b.claim(await stored())).toBe(false);

    // A подтверждает, что жива: через минуту журнал всё ещё занят
    for (let i = 0; i < 60; i++) {
      now += 1_000;
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect((await stored()).heartbeatAtMs).toBe(now);
    expect(await b.claim(await stored())).toBe(false);
    a.dispose();
    b.dispose();
  });

  it("журнал, который не подтверждали дольше порога, считается брошенным", async () => {
    const a = mk("A");
    const b = mk("B");
    const j = journal();
    await store.saveJournal(j);
    await a.claim(j);
    a.release(j.localId); // вкладка перестала подтверждать (упала)
    now += 2_000;
    expect(await b.claim(await stored())).toBe(false);
    now += 2_000;
    expect(await b.claim(await stored())).toBe(true);
    expect((await stored()).ownerId).toBe("B");
    b.dispose();
  });

  it("закрытый менеджер отпускает журнал сразу", async () => {
    const a = mk("A");
    const b = mk("B");
    const j = journal();
    await store.saveJournal(j);
    await a.claim(j);
    a.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(await b.claim(await stored())).toBe(true);
    b.dispose();
  });

  it("после release подтверждение не возвращает удалённый журнал", async () => {
    const a = mk("A");
    const j = journal();
    await store.saveJournal(j);
    await a.claim(j);
    a.release(j.localId);
    await store.dropRecording(j.localId);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await store.listJournals("s")).toEqual([]);
  });
});
