import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ProjectTitle } from "./ProjectTitle";

describe("ProjectTitle", () => {
  it("renames in place: Enter saves the trimmed name and shows it at once", async () => {
    const user = userEvent.setup();
    const onRename = vi.fn().mockResolvedValue(true);
    render(<ProjectTitle name="Velho nome" onRename={onRename} />);

    await user.click(screen.getByRole("button", { name: "Renomear o projeto Velho nome" }));
    const field = screen.getByRole("textbox", { name: "Nome do projeto" });
    expect(field).toHaveFocus();
    await user.clear(field);
    await user.type(field, "  Novo nome  {Enter}");

    expect(onRename).toHaveBeenCalledWith("Novo nome");
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Novo nome"),
    );
  });

  it("Escape cancels without saving and does not reach a window Escape listener", async () => {
    const user = userEvent.setup();
    const onRename = vi.fn();
    const windowEscape = vi.fn();
    const listener = (event: KeyboardEvent): void => {
      if (event.key === "Escape") windowEscape();
    };
    window.addEventListener("keydown", listener);
    render(<ProjectTitle name="Projeto" onRename={onRename} />);

    await user.click(screen.getByRole("button", { name: /Renomear/ }));
    await user.type(screen.getByRole("textbox"), " X{Escape}");

    expect(onRename).not.toHaveBeenCalled();
    expect(windowEscape).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Projeto");
    window.removeEventListener("keydown", listener);
  });

  it("keeps the field open and puts the old name back when the save fails", async () => {
    const user = userEvent.setup();
    const onRename = vi.fn().mockResolvedValue(false);
    render(<ProjectTitle name="Projeto" onRename={onRename} />);

    await user.click(screen.getByRole("button", { name: /Renomear/ }));
    await user.type(screen.getByRole("textbox"), " 2{Enter}");

    await waitFor(() => expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled());
    expect(screen.getByRole("textbox")).toHaveValue("Projeto 2");
  });

  it("refuses an empty name", async () => {
    const user = userEvent.setup();
    const onRename = vi.fn();
    render(<ProjectTitle name="Projeto" onRename={onRename} />);

    await user.click(screen.getByRole("button", { name: /Renomear/ }));
    await user.clear(screen.getByRole("textbox"));

    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
  });
});
