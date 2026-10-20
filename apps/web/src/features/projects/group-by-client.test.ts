import { describe, expect, it } from "vitest";
import type { ProjectOut } from "@/api/generated/types.gen";
import { groupByClient } from "@/features/projects/group-by-client";

function project(id: string, clientId: string, clientName: string): ProjectOut {
  return {
    id,
    client_id: clientId,
    client_name: clientName,
    name: `Проект ${id}`,
    description: null,
    script_template: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    archived_at: null,
  };
}

describe("groupByClient", () => {
  it("собирает проекты по клиентам в порядке появления", () => {
    const groups = groupByClient([
      project("1", "a", "Альфа"),
      project("2", "b", "Бета"),
      project("3", "a", "Альфа"),
    ]);
    expect(groups.map((group) => [group.name, group.projects.map((p) => p.id)])).toEqual([
      ["Альфа", ["1", "3"]],
      ["Бета", ["2"]],
    ]);
  });

  it("пустой список — нет групп", () => {
    expect(groupByClient([])).toEqual([]);
  });
});
