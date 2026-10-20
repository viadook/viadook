import { describe, expect, it } from "vitest";
import { preparationItems } from "@/features/interviews/preparation";

const stage = { id: "s1", title: "Введение", position: 0, children: [] };

describe("preparationItems", () => {
  it("без сценария и ссылки: нужно сделать сценарий и ссылку, профиль готов", () => {
    const items = preparationItems({ stages: [], respondent_link: null });
    expect(items.map((item) => [item.id, item.done])).toEqual([
      ["script", false],
      ["profile", true],
      ["link", false],
    ]);
  });

  it("выпущенная действующая ссылка и сценарий — всё готово", () => {
    const items = preparationItems({
      stages: [stage],
      respondent_link: {
        created_at: "2026-10-20T10:00:00Z",
        expires_at: "2026-10-27T10:00:00Z",
        expired: false,
      },
    });
    expect(items.every((item) => item.done)).toBe(true);
    expect(items[0]).toMatchObject({ id: "script", stageCount: 1 });
    expect(items[2]).toMatchObject({ id: "link", state: "active", expiresAt: "2026-10-27T10:00:00Z" });
  });

  it("истёкшая ссылка не считается готовой", () => {
    const items = preparationItems({
      stages: [stage],
      respondent_link: {
        created_at: "2026-10-01T10:00:00Z",
        expires_at: "2026-10-08T10:00:00Z",
        expired: true,
      },
    });
    expect(items[2]).toMatchObject({ id: "link", done: false, state: "expired" });
  });
});
