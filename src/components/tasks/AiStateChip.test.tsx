import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AiStateChip, aiTaskState } from "./AiStateChip";

describe("aiTaskState — docs/03 §3–4", () => {
  it("queues todo and inbox tasks", () => {
    expect(aiTaskState({ status: "todo", is_ai_blocker: false })).toBe("queued");
    expect(aiTaskState({ status: "inbox", is_ai_blocker: false })).toBe("queued");
  });

  it("is working while in_progress", () => {
    expect(aiTaskState({ status: "in_progress", is_ai_blocker: false })).toBe("working");
  });

  it("is blocked by status, regardless of is_ai_blocker", () => {
    expect(aiTaskState({ status: "blocked", is_ai_blocker: false })).toBe("blocked");
  });

  it("is blocked by is_ai_blocker even mid in_progress", () => {
    expect(aiTaskState({ status: "in_progress", is_ai_blocker: true })).toBe("blocked");
  });

  it("is done and cancelled from their own statuses", () => {
    expect(aiTaskState({ status: "done", is_ai_blocker: false })).toBe("done");
    expect(aiTaskState({ status: "cancelled", is_ai_blocker: false })).toBe("cancelled");
  });

  it("falls back to review for the remaining status", () => {
    expect(aiTaskState({ status: "review", is_ai_blocker: false })).toBe("review");
  });
});

describe("AiStateChip", () => {
  it("renders the pt-PT label and an aria-label", () => {
    render(<AiStateChip task={{ status: "todo", is_ai_blocker: false }} />);
    expect(screen.getByTestId("ai-state-chip")).toHaveTextContent("Na fila");
    // pt-PT words — "agente", not "AI".
    expect(screen.getByRole("status")).toHaveAttribute("aria-label", "Estado do agente: Na fila");
  });

  it("shows a pulse only while working", () => {
    const { rerender } = render(
      <AiStateChip task={{ status: "in_progress", is_ai_blocker: false }} />,
    );
    expect(screen.getByTestId("ai-state-chip-pulse")).toBeInTheDocument();

    rerender(<AiStateChip task={{ status: "todo", is_ai_blocker: false }} />);
    expect(screen.queryByTestId("ai-state-chip-pulse")).not.toBeInTheDocument();
  });

  it("colours blocked terracotta and done teal", () => {
    render(<AiStateChip task={{ status: "blocked", is_ai_blocker: false }} />);
    expect(screen.getByTestId("ai-state-chip")).toHaveClass("text-terracotta");

    render(<AiStateChip task={{ status: "done", is_ai_blocker: false }} />);
    expect(screen.getAllByTestId("ai-state-chip")[1]).toHaveClass("text-teal");
  });
});
