import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  projectsArchiveProject,
  projectsCreateProject,
  projectsGetProject,
  projectsListProjects,
  projectsUnarchiveProject,
  projectsUpdateProject,
} from "@/api/generated/sdk.gen";
import type { ProjectCreate, ProjectPatch } from "@/api/generated/types.gen";
import { LIST_PAGE_SIZE, SELECT_PAGE_SIZE } from "@/features/clients/queries";

export const projectsKey = ["projects"] as const;

export function useProjectsList(clientId: string, includeArchived: boolean) {
  return useInfiniteQuery({
    queryKey: [...projectsKey, "list", { clientId, includeArchived }],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) =>
      (
        await projectsListProjects({
          query: {
            client_id: clientId,
            include_archived: includeArchived,
            limit: LIST_PAGE_SIZE,
            cursor: pageParam,
          },
          throwOnError: true,
        })
      ).data,
    getNextPageParam: (last) => last.next_cursor ?? null,
  });
}

/** Все проекты одной страницей — для фильтров и выбора проекта при создании интервью. */
export function useProjectOptions(clientId?: string | null) {
  return useQuery({
    queryKey: [...projectsKey, "options", { clientId: clientId ?? null }],
    queryFn: async () =>
      (
        await projectsListProjects({
          query: { client_id: clientId ?? null, limit: SELECT_PAGE_SIZE },
          throwOnError: true,
        })
      ).data.items,
  });
}

export function useProject(id: string) {
  return useQuery({
    queryKey: [...projectsKey, "detail", id],
    queryFn: async () => (await projectsGetProject({ path: { project_id: id }, throwOnError: true })).data,
  });
}

export const projectsApi = {
  create: async (body: ProjectCreate) => (await projectsCreateProject({ body, throwOnError: true })).data,
  update: async (id: string, body: ProjectPatch) =>
    (await projectsUpdateProject({ path: { project_id: id }, body, throwOnError: true })).data,
  archive: async (id: string) =>
    (await projectsArchiveProject({ path: { project_id: id }, throwOnError: true })).data,
  unarchive: async (id: string) =>
    (await projectsUnarchiveProject({ path: { project_id: id }, throwOnError: true })).data,
};
