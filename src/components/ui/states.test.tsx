import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { EmptyState } from "./EmptyState";
import { ErrorState } from "./ErrorState";
import { Skeleton } from "./Skeleton";

describe("EmptyState", () => {
  it("says what will appear and how to add the first one", () => {
    render(
      <EmptyState
        data-testid="tasks-empty"
        title="Ainda não há tarefas"
        description="Cria a primeira com n."
        action={<button type="button">Nova tarefa</button>}
      />,
    );
    const region = screen.getByTestId("tasks-empty");
    expect(region).toHaveAttribute("data-state", "empty");
    expect(region).toHaveTextContent("Ainda não há tarefas");
    expect(region).toHaveTextContent("Cria a primeira com n.");
    expect(screen.getByRole("button", { name: "Nova tarefa" })).toBeInTheDocument();
  });

  it("is unframed unless asked, so it never becomes a card in a card", () => {
    render(
      <>
        <EmptyState data-testid="a" title="A" />
        <EmptyState data-testid="b" title="B" framed />
      </>,
    );
    expect(screen.getByTestId("a")).not.toHaveClass("border-dashed");
    expect(screen.getByTestId("b")).toHaveClass("border-dashed");
  });
});

describe("ErrorState", () => {
  it("is an alert with what failed, what to do and a retry slot", () => {
    render(
      <ErrorState
        title="Não foi possível ler a atividade."
        description="Recarrega a página."
        action={<button type="button">Tentar de novo</button>}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveAttribute("data-state", "error");
    expect(alert).toHaveTextContent("Não foi possível ler a atividade.");
    expect(alert).toHaveTextContent("Recarrega a página.");
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });
});

describe("Skeleton", () => {
  it("announces loading politely and hides the shapes", () => {
    render(<Skeleton lines={3} />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-busy", "true");
    expect(status).toHaveTextContent("A carregar…");
    const shapes = status.querySelector("[aria-hidden='true']");
    expect(shapes?.children).toHaveLength(3);
  });

  it("stops pulsing under reduced motion", () => {
    const { container } = render(<Skeleton />);
    const bar = container.querySelector(".animate-pulse");
    expect(bar).toHaveClass("motion-reduce:animate-none");
  });

  it("draws table rows × columns", () => {
    const { container } = render(<Skeleton variant="table-rows" rows={6} columns={4} />);
    const rows = container.querySelectorAll("[data-skeleton-row]");
    expect(rows).toHaveLength(6);
    expect(rows[0]!.children).toHaveLength(4);
  });

  it("draws a block of the given height", () => {
    const { container } = render(
      <Skeleton variant="block" height="240px" label="A carregar o gráfico" />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("A carregar o gráfico");
    expect(container.querySelector(".rounded-panel")).toHaveStyle({ height: "240px" });
  });

  it("draws the same shapes on every render (no randomness)", () => {
    const first = render(<Skeleton variant="table-rows" />).container.innerHTML;
    const second = render(<Skeleton variant="table-rows" />).container.innerHTML;
    expect(first).toBe(second);
  });
});

describe("state titles as headings", () => {
  it("draw the title as a paragraph by default, so a region adds no heading", () => {
    render(<ErrorState title="Falhou" />);
    render(<EmptyState title="Vazio" />);
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("draw it as the page heading when the state is the page", () => {
    render(<ErrorState as="h1" title="Link inválido ou desativado" />);
    render(<EmptyState as="h2" title="Ainda não há quadros" />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Link inválido ou desativado" }),
    ).toHaveClass("text-terracotta");
    expect(
      screen.getByRole("heading", { level: 2, name: "Ainda não há quadros" }),
    ).toBeInTheDocument();
  });
});
