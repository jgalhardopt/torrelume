import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CreatorChip } from "./CreatorChip";

describe("CreatorChip", () => {
  it("names the creator for the eye and the screen reader, in plain muted text", () => {
    render(<CreatorChip task={{ origin: "mcp", source: "agent:builder-1" }} />);
    const chip = screen.getByTestId("task-creator");
    expect(chip).toHaveTextContent("builder-1");
    expect(chip).toHaveTextContent("Criada pelo agente builder-1");
    // Who created a task is not an agent at work: no orange.
    expect(chip.className).toContain("text-text-muted");
    expect(chip.className).not.toContain("text-orange");
    // Plain text now, not a dashed chip.
    expect(chip.className).not.toContain("border");
  });

  it("Alex's own tasks stay muted", () => {
    render(<CreatorChip task={{ origin: "ui", source: null }} />);
    expect(screen.getByTestId("task-creator").className).toContain("text-text-muted");
    expect(screen.getByTestId("task-creator")).toHaveTextContent("Criada por Alex");
  });

  it("renders a hostile source as text", () => {
    const { container } = render(
      <CreatorChip task={{ origin: "webhook", source: "<img src=x onerror=alert(1)>" }} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByTestId("task-creator")).toHaveAttribute("data-creator", "integration");
  });
});
