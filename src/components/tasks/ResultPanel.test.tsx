import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResultPanel } from "./ResultPanel";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ResultPanel", () => {
  it("shows the empty state when there is no result", () => {
    render(<ResultPanel resultMd={null} />);
    expect(screen.getByTestId("result-panel-empty")).toBeInTheDocument();
    expect(screen.queryByText("Copiar")).not.toBeInTheDocument();
  });

  it("treats a blank/whitespace result as empty", () => {
    render(<ResultPanel resultMd={"   \n  "} />);
    expect(screen.getByTestId("result-panel-empty")).toBeInTheDocument();
  });

  it("renders result_md through the safe markdown renderer", () => {
    render(<ResultPanel resultMd={"# Feito\n\nDeploy **concluído**."} />);
    expect(screen.getByRole("heading", { name: "Feito" })).toBeInTheDocument();
    expect(screen.getByText("concluído").tagName).toBe("STRONG");
  });

  it("shows the completed timestamp when given", () => {
    render(<ResultPanel resultMd="ok" completedAt="2026-09-16T10:00:00Z" />);
    expect(screen.getByTestId("result-panel-timestamp")).toBeInTheDocument();
  });

  it("has no link while no kanban address is configured", () => {
    vi.stubEnv("NEXT_PUBLIC_KANBAN_TASK_URL", "");
    render(<ResultPanel resultMd="ok" externalRef="gsp-task-42" />);
    expect(screen.queryByTestId("result-panel-external-ref")).not.toBeInTheDocument();
  });

  it("refuses an address that is not http(s)", () => {
    vi.stubEnv("NEXT_PUBLIC_KANBAN_TASK_URL", "javascript:alert(1)//");
    render(<ResultPanel resultMd="ok" externalRef="gsp-task-42" />);
    expect(screen.queryByTestId("result-panel-external-ref")).not.toBeInTheDocument();
  });

  it("links a kanban-looking external_ref to the kanban host", () => {
    vi.stubEnv("NEXT_PUBLIC_KANBAN_TASK_URL", "https://kanban.example.com/tasks");
    render(<ResultPanel resultMd="ok" externalRef="gsp-task-42" />);
    const link = screen.getByTestId("result-panel-external-ref");
    expect(link).toHaveAttribute("href", "https://kanban.example.com/tasks/gsp-task-42");
    expect(link).toHaveTextContent("gsp-task-42");
  });

  it("does not link an external_ref that is not a bare kanban id", () => {
    vi.stubEnv("NEXT_PUBLIC_KANBAN_TASK_URL", "https://kanban.example.com/tasks/");
    render(<ResultPanel resultMd="ok" externalRef="https://example.com/x y" />);
    expect(screen.queryByTestId("result-panel-external-ref")).not.toBeInTheDocument();
  });

  it("copies the result to the clipboard", async () => {
    // `userEvent.setup()` installs its own real Clipboard stub on `navigator.clipboard`
    // (writeToClipboard: true by default), so this reads it back rather than spying —
    // asserting on the actual clipboard content the button put there.
    const user = userEvent.setup();
    render(<ResultPanel resultMd="conteúdo do resultado" />);

    await user.click(screen.getByText("Copiar"));

    expect(await navigator.clipboard.readText()).toBe("conteúdo do resultado");
    expect(await screen.findByText("Copiado")).toBeInTheDocument();
  });

  it("collapses long results behind a toggle", async () => {
    const user = userEvent.setup();
    const longResult = Array.from({ length: 50 }, (_, i) => `linha ${i + 1}`).join("\n");
    render(<ResultPanel resultMd={longResult} />);

    expect(screen.queryByText("linha 50")).not.toBeInTheDocument();
    const toggle = screen.getByText("Mostrar tudo (50 linhas)");

    await user.click(toggle);

    expect(screen.getByText("linha 50")).toBeInTheDocument();
    expect(screen.getByText("Mostrar menos")).toBeInTheDocument();
  });

  it("does not collapse a short result", () => {
    render(<ResultPanel resultMd={"linha 1\nlinha 2"} />);
    expect(screen.queryByText(/Mostrar tudo/)).not.toBeInTheDocument();
  });
});
