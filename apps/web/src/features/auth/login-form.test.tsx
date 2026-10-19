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

function renderForm() {
  return render(
    <NextIntlClientProvider locale="ru" messages={messages}>
      <QueryClientProvider client={makeQueryClient()}>
        <LoginForm />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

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
});
