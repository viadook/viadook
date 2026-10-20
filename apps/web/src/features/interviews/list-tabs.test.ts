import { describe, expect, it } from "vitest";
import { pickDefaultTab, tabCount } from "@/features/interviews/list-tabs";

describe("pickDefaultTab", () => {
  it("есть активные — «Идут сейчас»", () => {
    expect(pickDefaultTab({ active: 1, planned: 5, finished: 2 })).toBe("active");
  });
  it("нет активных, есть запланированные — «Запланированы»", () => {
    expect(pickDefaultTab({ active: 0, planned: 3, finished: 9 })).toBe("planned");
  });
  it("остальное — «Все»", () => {
    expect(pickDefaultTab({ active: 0, planned: 0, finished: 4 })).toBe("all");
    expect(pickDefaultTab({ active: 0, planned: 0, finished: 0 })).toBe("all");
  });
});

describe("tabCount", () => {
  it("у «Все» — сумма трёх счётчиков", () => {
    const summary = { active: 1, planned: 2, finished: 3 };
    expect(tabCount(summary, "active")).toBe(1);
    expect(tabCount(summary, "planned")).toBe(2);
    expect(tabCount(summary, "finished")).toBe(3);
    expect(tabCount(summary, "all")).toBe(6);
  });
});
