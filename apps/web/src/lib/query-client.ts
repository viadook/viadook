import { QueryClient } from "@tanstack/react-query";

export const meQueryKey = ["me"] as const;

function shouldRetry(failureCount: number, error: unknown) {
  // ApiError не импортируем: api.ts сам читает кэш отсюда. Повторы на 4xx не нужны.
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number" && status >= 400 && status < 500) return false;
  return failureCount < 2;
}

export function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 0, retry: shouldRetry },
      mutations: { retry: false },
    },
  });
}

let browserClient: QueryClient | undefined;

/** На сервере — новый клиент на каждый запрос, в браузере — один на вкладку. */
export function getQueryClient() {
  if (typeof window === "undefined") return makeQueryClient();
  browserClient ??= makeQueryClient();
  return browserClient;
}
