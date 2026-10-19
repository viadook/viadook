import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch } from "@/lib/api";
import { getQueryClient, meQueryKey } from "@/lib/query-client";

function problem(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

describe("ApiError", () => {
  it("разбирает application/problem+json", async () => {
    const error = await ApiError.fromResponse(
      problem(401, { code: "invalid_credentials", detail: "Wrong email or password", status: 401 }),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(401);
    expect(error.code).toBe("invalid_credentials");
    expect(error.detail).toBe("Wrong email or password");
  });

  it("при теле не в формате problem использует code unknown", async () => {
    const error = await ApiError.fromResponse(
      new Response("boom", { status: 502, statusText: "Bad Gateway" }),
    );
    expect(error.status).toBe(502);
    expect(error.code).toBe("unknown");
    expect(error.detail).toBe("Bad Gateway");
  });
});

describe("apiFetch", () => {
  it("бросает ApiError на неуспешный ответ", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(problem(404, { code: "not_found", detail: "no" })));
    await expect(apiFetch(new Request("http://localhost/api/v1/x"))).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("добавляет X-CSRF-Token к изменяющим запросам из кэша me", async () => {
    getQueryClient().setQueryData(meQueryKey, { csrf_token: "csrf-1" });
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch(new Request("http://localhost/api/v1/auth/logout", { method: "POST" }));
    await apiFetch(new Request("http://localhost/api/v1/auth/me"));

    const [post, get] = fetchMock.mock.calls.map(([request]) => request as Request);
    expect(post.headers.get("X-CSRF-Token")).toBe("csrf-1");
    expect(get.headers.has("X-CSRF-Token")).toBe(false);
  });
});
