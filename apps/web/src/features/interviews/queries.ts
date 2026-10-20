import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  interviewsArchiveInterview,
  interviewsCreateInterview,
  interviewsDeviceProfiles,
  interviewsGetInterview,
  interviewsInterviewsSummary,
  interviewsIssueRespondentLink,
  interviewsListInterviews,
  interviewsRevokeRespondentLink,
  interviewsUnarchiveInterview,
  interviewsUpdateInterview,
} from "@/api/generated/sdk.gen";
import type { InterviewCreate, InterviewPatch, InterviewStatus } from "@/api/generated/types.gen";
import { LIST_PAGE_SIZE } from "@/features/clients/queries";

export const interviewsKey = ["interviews"] as const;

export type InterviewFilters = {
  /** Любой из статусов; `null` — без фильтра. */
  statuses?: InterviewStatus[] | null;
  /** Поиск по названию интервью, проекта, клиента. */
  q?: string;
  clientId?: string | null;
  projectId?: string | null;
  includeArchived?: boolean;
};

/** Счётчики вкладок списка (без архивных). */
export function useInterviewsSummary() {
  return useQuery({
    queryKey: [...interviewsKey, "summary"],
    queryFn: async () => (await interviewsInterviewsSummary({ throwOnError: true })).data,
  });
}

export function useInterviewsList(filters: InterviewFilters) {
  return useInfiniteQuery({
    queryKey: [...interviewsKey, "list", filters],
    initialPageParam: null as string | null,
    // При смене вкладки или поиска показываем прежний список, пока грузится новый, — без мерцания скелетона
    placeholderData: keepPreviousData,
    queryFn: async ({ pageParam }) =>
      (
        await interviewsListInterviews({
          query: {
            status: filters.statuses ?? null,
            q: filters.q?.trim() || null,
            client_id: filters.clientId ?? null,
            project_id: filters.projectId ?? null,
            include_archived: filters.includeArchived ?? false,
            limit: LIST_PAGE_SIZE,
            cursor: pageParam,
          },
          throwOnError: true,
        })
      ).data,
    getNextPageParam: (last) => last.next_cursor ?? null,
  });
}

export function useInterview(id: string) {
  return useQuery({
    queryKey: [...interviewsKey, "detail", id],
    queryFn: async () =>
      (await interviewsGetInterview({ path: { interview_id: id }, throwOnError: true })).data,
  });
}

export function useDeviceProfiles() {
  return useQuery({
    queryKey: ["device-profiles"],
    queryFn: async () => (await interviewsDeviceProfiles({ throwOnError: true })).data,
    staleTime: 5 * 60_000,
  });
}

export const interviewsApi = {
  create: async (body: InterviewCreate) =>
    (await interviewsCreateInterview({ body, throwOnError: true })).data,
  update: async (id: string, body: InterviewPatch) =>
    (await interviewsUpdateInterview({ path: { interview_id: id }, body, throwOnError: true })).data,
  archive: async (id: string) =>
    (await interviewsArchiveInterview({ path: { interview_id: id }, throwOnError: true })).data,
  unarchive: async (id: string) =>
    (await interviewsUnarchiveInterview({ path: { interview_id: id }, throwOnError: true })).data,
  issueLink: async (id: string) =>
    (await interviewsIssueRespondentLink({ path: { interview_id: id }, throwOnError: true })).data,
  revokeLink: async (id: string) =>
    interviewsRevokeRespondentLink({ path: { interview_id: id }, throwOnError: true }),
};
