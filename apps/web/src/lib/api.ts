import type { MeOut } from "@/api/generated/types.gen";
import { getQueryClient, meQueryKey } from "@/lib/query-client";

export const CSRF_HEADER = "X-CSRF-Token";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Ошибка API: `code` — стабильный английский код из application/problem+json. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;

  constructor(status: number, code: string, detail: string) {
    super(detail || code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.detail = detail;
  }

  static async fromResponse(response: Response): Promise<ApiError> {
    let code = "unknown";
    let detail = response.statusText;
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("json")) {
      try {
        const body: unknown = await response.json();
        if (body && typeof body === "object") {
          const problem = body as { code?: unknown; detail?: unknown };
          if (typeof problem.code === "string") code = problem.code;
          if (typeof problem.detail === "string") detail = problem.detail;
        }
      } catch {
        // тело не разобрать — остаётся unknown
      }
    }
    return new ApiError(response.status, code, detail);
  }
}

/**
 * fetch для сгенерированного клиента: добавляет X-CSRF-Token к изменяющим запросам
 * (токен берётся из кэша `me`) и превращает ответы с ошибкой в ApiError.
 */
export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  if (!SAFE_METHODS.has(request.method.toUpperCase())) {
    const me = getQueryClient().getQueryData<MeOut>(meQueryKey);
    if (me) request.headers.set(CSRF_HEADER, me.csrf_token);
  }
  let response: Response;
  try {
    response = await fetch(request);
  } catch {
    throw new ApiError(0, "network_error", "Network request failed");
  }
  if (!response.ok) throw await ApiError.fromResponse(response);
  return response;
}
