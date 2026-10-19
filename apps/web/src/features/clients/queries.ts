import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  clientsArchiveClient,
  clientsCreateClient,
  clientsGetClient,
  clientsListClients,
  clientsUnarchiveClient,
  clientsUpdateClient,
} from "@/api/generated/sdk.gen";
import type { ClientCreate, ClientPatch } from "@/api/generated/types.gen";

export const clientsKey = ["clients"] as const;

/** Максимальный размер страницы API; для выпадающих списков берём одну страницу. */
export const SELECT_PAGE_SIZE = 200;
export const LIST_PAGE_SIZE = 20;

export function useClientsList(includeArchived: boolean) {
  return useInfiniteQuery({
    queryKey: [...clientsKey, "list", { includeArchived }],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) =>
      (
        await clientsListClients({
          query: { include_archived: includeArchived, limit: LIST_PAGE_SIZE, cursor: pageParam },
          throwOnError: true,
        })
      ).data,
    getNextPageParam: (last) => last.next_cursor ?? null,
  });
}

/** Все клиенты одной страницей — для фильтров и выбора проекта. */
export function useClientOptions(includeArchived = false) {
  return useQuery({
    queryKey: [...clientsKey, "options", { includeArchived }],
    queryFn: async () =>
      (
        await clientsListClients({
          query: { include_archived: includeArchived, limit: SELECT_PAGE_SIZE },
          throwOnError: true,
        })
      ).data.items,
  });
}

export function useClient(id: string) {
  return useQuery({
    queryKey: [...clientsKey, "detail", id],
    queryFn: async () => (await clientsGetClient({ path: { client_id: id }, throwOnError: true })).data,
  });
}

export const clientsApi = {
  create: async (body: ClientCreate) => (await clientsCreateClient({ body, throwOnError: true })).data,
  update: async (id: string, body: ClientPatch) =>
    (await clientsUpdateClient({ path: { client_id: id }, body, throwOnError: true })).data,
  archive: async (id: string) =>
    (await clientsArchiveClient({ path: { client_id: id }, throwOnError: true })).data,
  unarchive: async (id: string) =>
    (await clientsUnarchiveClient({ path: { client_id: id }, throwOnError: true })).data,
};
