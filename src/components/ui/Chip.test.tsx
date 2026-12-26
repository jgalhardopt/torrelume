import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Chip } from "./Chip";

describe("Chip", () => {
  it("is a real toggle button with aria-pressed", async () => {
    const onClick = vi.fn();
    render(
      <>
        <Chip selected onClick={onClick}>
          Só meus
        </Chip>
        <Chip selected={false}>Só agentes</Chip>
      </>,
    );

    const on = screen.getByRole("button", { name: "Só meus" });
    const off = screen.getByRole("button", { name: "Só agentes" });
    expect(on).toHaveAttribute("aria-pressed", "true");
    expect(off).toHaveAttribute("aria-pressed", "false");
    expect(on).toHaveAttribute("type", "button");

    await userEvent.click(on);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("tells selected from unselected by fill and a check mark, not colour alone", () => {
    const { container } = render(
      <>
        <Chip selected>Todos</Chip>
        <Chip selected={false}>Só meus</Chip>
      </>,
    );
    const [on, off] = screen.getAllByRole("button");
    expect(on).toHaveClass("bg-teal");
    expect(off).not.toHaveClass("bg-teal");
    expect(on!.querySelector("svg")).not.toBeNull();
    expect(off!.querySelector("svg")).toBeNull();
    expect(container.querySelectorAll("[data-selected='true']")).toHaveLength(1);
  });

  it("renders a link with aria-current when given href", () => {
    render(
      <Chip selected href="/analytics?days=30">
        30 d
      </Chip>,
    );
    const link = screen.getByRole("link", { name: "30 d" });
    expect(link).toHaveAttribute("href", "/analytics?days=30");
    expect(link).toHaveAttribute("aria-current", "page");
    expect(link).not.toHaveAttribute("aria-pressed");
  });

  it("shows a count as plain figures", () => {
    render(
      <Chip selected={false} count={12}>
        Abertas
      </Chip>,
    );
    expect(screen.getByRole("button")).toHaveTextContent("Abertas12");
    expect(screen.getByText("12")).toHaveClass("tabular-nums");
  });

  it("is a control-height, never-wrapping control", () => {
    render(<Chip selected={false}>Filtro</Chip>);
    expect(screen.getByRole("button")).toHaveClass("control-sm", "whitespace-nowrap");
  });
});
