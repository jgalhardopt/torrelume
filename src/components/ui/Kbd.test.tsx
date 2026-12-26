import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Kbd } from "./Kbd";

describe("Kbd", () => {
  it("is hidden on touch screens and from screen readers", () => {
    render(
      <button type="button" aria-keyshortcuts="n">
        Tarefa <Kbd>n</Kbd>
      </button>,
    );
    // The key is not part of the button's name: no more "Tarefas n".
    expect(screen.getByRole("button", { name: "Tarefa" })).toBeInTheDocument();
    const key = screen.getByText("n");
    expect(key.tagName).toBe("KBD");
    expect(key).toHaveAttribute("aria-hidden", "true");
    expect(key).toHaveClass("pointer-coarse:hidden", "font-mono");
  });
});
