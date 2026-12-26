import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { StatusPill } from "./StatusPill";

describe("StatusPill (ui)", () => {
  it("renders the pt-PT word, never the raw enum", () => {
    render(<StatusPill kind="task" status="done" />);
    expect(screen.getByText("Concluída")).toBeInTheDocument();
    expect(screen.queryByText("done")).not.toBeInTheDocument();
  });

  it("paints the brand tone of the status", () => {
    render(<StatusPill kind="task" status="blocked" />);
    const pill = screen.getByText("Bloqueada");
    expect(pill).toHaveAttribute("data-tone", "terracotta");
    expect(pill).toHaveClass("text-terracotta");
  });

  it("keeps the raw value only as a data attribute for tests and styling", () => {
    render(<StatusPill kind="approval" status="pending" />);
    expect(screen.getByText("Pendente")).toHaveAttribute("data-status", "pending");
  });

  it("strikes cancelled work through", () => {
    render(<StatusPill kind="task" status="cancelled" />);
    expect(screen.getByText("Cancelada")).toHaveClass("line-through");
  });

  it("knows keys, mandates, agents and services", () => {
    render(
      <>
        <StatusPill kind="key" status="suspended" />
        <StatusPill kind="mandate" status="active" />
        <StatusPill kind="agent" status="working" />
        <StatusPill kind="service" status="stale" />
      </>,
    );
    expect(screen.getByText("Suspensa")).toHaveAttribute("data-tone", "orange");
    expect(screen.getByText("Ativo")).toHaveAttribute("data-tone", "teal");
    expect(screen.getByText("Em curso")).toHaveAttribute("data-tone", "orange");
    expect(screen.getByText("Sem sinal")).toHaveAttribute("data-tone", "terracotta");
  });

  it("never wraps and stays 12 px", () => {
    render(<StatusPill kind="task" status="in_progress" />);
    expect(screen.getByText("Em curso")).toHaveClass("whitespace-nowrap", "text-xs");
  });

  it("takes a label override", () => {
    render(<StatusPill kind="task" status="review" label="À espera do Alex" />);
    expect(screen.getByText("À espera do Alex")).toHaveAttribute("data-tone", "orange");
  });
});
