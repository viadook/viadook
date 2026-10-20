import { describe, expect, it } from "vitest";
import { initials } from "@/lib/initials";

describe("initials", () => {
  it("берёт первые буквы двух слов", () => {
    expect(initials("Анна Петровна Иванова")).toBe("АП");
    expect(initials("  мария  ")).toBe("М");
  });

  it("пустое имя — пустая строка", () => {
    expect(initials("")).toBe("");
  });
});
