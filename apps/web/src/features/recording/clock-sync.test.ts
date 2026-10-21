import { describe, expect, it } from "vitest";
import { measureClock } from "./clock-sync";

/** Часы устройства отстают от серверных на skewMs; обмен занимает rtt, ответ формируется посередине. */
function scenario(rtts: number[], skewMs = 5000) {
  let t = 1_000_000;
  let i = 0;
  const now = () => t;
  const readServerMs = async () => {
    const rtt = rtts[i++] ?? 100;
    const sentAt = t;
    t += rtt;
    return sentAt + rtt / 2 + skewMs;
  };
  return { now, readServerMs };
}

describe("measureClock", () => {
  it("берёт обмен с наименьшей задержкой и находит сдвиг", async () => {
    const { now, readServerMs } = scenario([120, 40, 300, 25, 90]);
    const sample = await measureClock(readServerMs, { samples: 5, now });
    expect(sample?.rttMs).toBe(25);
    expect(sample?.offsetMs).toBeCloseTo(5000, 6);
  });

  it("пропускает неудачные запросы", async () => {
    let calls = 0;
    const { now, readServerMs } = scenario([30]);
    const flaky = async () => {
      if (calls++ < 2) throw new Error("offline");
      return readServerMs();
    };
    const sample = await measureClock(flaky, { samples: 4, now });
    expect(sample?.rttMs).toBe(30);
  });

  it("без единого ответа возвращает null", async () => {
    const sample = await measureClock(async () => Promise.reject(new Error("offline")), { samples: 3 });
    expect(sample).toBeNull();
  });
});
