import type { ProjectOut } from "@/api/generated/types.gen";

export type ClientGroup = { id: string; name: string; projects: ProjectOut[] };

/** Проекты, сгруппированные по клиентам (порядок — по первому появлению клиента). */
export function groupByClient(projects: ProjectOut[]): ClientGroup[] {
  const groups = new Map<string, ClientGroup>();
  for (const project of projects) {
    const group = groups.get(project.client_id) ?? {
      id: project.client_id,
      name: project.client_name,
      projects: [],
    };
    group.projects.push(project);
    groups.set(project.client_id, group);
  }
  return [...groups.values()];
}
