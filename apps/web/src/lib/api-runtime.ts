import type { CreateClientConfig } from "@/api/generated/client.gen";
import { apiFetch } from "@/lib/api";

/** Общие настройки сгенерированного клиента: один origin, cookie сессии, ошибки как исключения. */
export const createClientConfig: CreateClientConfig = (config) => ({
  ...config,
  baseUrl: "",
  credentials: "include",
  throwOnError: true,
  fetch: apiFetch,
});
