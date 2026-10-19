import { useQuery, useQueryClient } from "@tanstack/react-query";
import { meApiV1AuthMeGet } from "@/api/generated/sdk.gen";
import type { MeOut } from "@/api/generated/types.gen";
import { meQueryKey } from "@/lib/query-client";

export function useMe() {
  return useQuery({
    queryKey: meQueryKey,
    queryFn: async () => (await meApiV1AuthMeGet({ throwOnError: true })).data,
  });
}

export function useSetMe() {
  const queryClient = useQueryClient();
  return (me: MeOut) => queryClient.setQueryData(meQueryKey, me);
}
