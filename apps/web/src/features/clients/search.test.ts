import { describe, expect, it } from "vitest";
import { matchesName } from "@/features/clients/search";

describe("matchesName", () => {
  it("пустой запрос подходит всем", () => {
    expect(matchesName("Демо-клиент", "")).toBe(true);
    expect(matchesName("Демо-клиент", "   ")).toBe(true);
  });

  it("ищет подстроку без учёта регистра", () => {
    expect(matchesName("Демо-клиент", "КЛИЕН")).toBe(true);
    expect(matchesName("Демо-клиент", " демо ")).toBe(true);
  });

  it("не находит чужое", () => {
    expect(matchesName("Демо-клиент", "банк")).toBe(false);
  });
});
