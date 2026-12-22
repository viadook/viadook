import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoginForm } from "@/features/auth/login-form";
import { makeQueryClient } from "@/lib/query-client";
import messages from "../../../messages/ru.json";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

function renderForm(props: Parameters<typeof LoginForm>[0] = {}) {
  return render(
    <NextIntlClientProvider locale="ru" messages={messages}>
      <QueryClientProvider client={makeQueryClient()}>
        <LoginForm {...props} />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

const me = {
  user: { id: "u1", email: "anna@example.com", display_name: "Anna" },
  workspace: { id: "w1", name: "WS" },
  role: "researcher",
  csrf_token: "csrf",
  must_change_password: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
  replace.mockReset();
});

describe("LoginForm", () => {
  it("показывает текст ошибки по code ответа API", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ code: "invalid_credentials", detail: "Wrong email or password" }), {
          status: 401,
          headers: { "content-type": "application/problem+json" },
        }),
      ),
    );
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByLabelText("Почта"), "anna@example.com");
    await user.type(screen.getByLabelText("Пароль"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "Войти" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(messages.errors.invalid_credentials);
    expect(replace).not.toHaveBeenCalled();
  });

  it("для неизвестного code показывает запасной текст", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ code: "something_new" }), {
          status: 500,
          headers: { "content-type": "application/problem+json" },
        }),
      ),
    );
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByLabelText("Почта"), "anna@example.com");
    await user.type(screen.getByLabelText("Пароль"), "password-123");
    await user.click(screen.getByRole("button", { name: "Войти" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(messages.errors.unknown);
  });

  it("не отправляет форму с пустыми полями", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("button", { name: "Войти" }));

    expect(await screen.findAllByText(messages.validation.required)).toHaveLength(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("подставляет почту из ссылки и не входит, если пароля нет", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderForm({ initialEmail: "anna@example.com" });

    expect(screen.getByLabelText("Почта")).toHaveValue("anna@example.com");
    expect(screen.getByLabelText("Пароль")).toHaveValue("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("по ссылке с почтой и паролем сразу входит и очищает адрес", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify(me), { status: 200, headers: { "content-type": "application/json" } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const replaceState = vi.spyOn(window.history, "replaceState");
    renderForm({ initialEmail: "anna@example.com", initialPassword: "password-123" });

    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = fetchMock.mock.calls[0][0] as Request;
    expect(await request.json()).toEqual({ email: "anna@example.com", password: "password-123" });
    expect(replaceState).toHaveBeenCalledWith(null, "", "/");
  });

  it("по ссылке с неверным паролем показывает ошибку и не зацикливается", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: "invalid_credentials", detail: "Wrong" }), {
        status: 401,
        headers: { "content-type": "application/problem+json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderForm({ initialEmail: "anna@example.com", initialPassword: "wrong-password" });

    expect(await screen.findByRole("alert")).toHaveTextContent(messages.errors.invalid_credentials);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
  });
});
