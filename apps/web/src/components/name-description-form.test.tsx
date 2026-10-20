import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { NameDescriptionForm } from "@/components/name-description-form";
import { renderWithProviders } from "@/test-utils";

describe("NameDescriptionForm", () => {
  it("при правке «Сохранить» доступна только после изменений", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderWithProviders(
      <NameDescriptionForm
        initial={{ name: "Старое", description: null }}
        submitLabel="Сохранить"
        onSubmit={onSubmit}
      />,
    );

    const save = screen.getByRole("button", { name: "Сохранить" });
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText("Название"), " 2");
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ name: "Старое 2", description: null }));
  });

  it("при создании требует название и обрезает пробелы", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderWithProviders(<NameDescriptionForm submitLabel="Создать" onSubmit={onSubmit} />);

    await user.click(screen.getByRole("button", { name: "Создать" }));
    expect(await screen.findByText("Заполните поле")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Название"), "  Банк  ");
    await user.type(screen.getByLabelText("Описание"), "  Заметка ");
    await user.click(screen.getByRole("button", { name: "Создать" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ name: "Банк", description: "Заметка" }));
  });

  it("в режиме только чтения кнопки сохранения нет", () => {
    renderWithProviders(
      <NameDescriptionForm
        initial={{ name: "Архивный", description: null }}
        submitLabel="Сохранить"
        onSubmit={vi.fn()}
        disabled
      />,
    );
    expect(screen.queryByRole("button", { name: "Сохранить" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Название")).toBeDisabled();
  });
});
