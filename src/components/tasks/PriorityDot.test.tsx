import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PriorityDot } from "./PriorityDot";

describe("PriorityDot", () => {
  it("labels each priority for assistive tech", () => {
    render(<PriorityDot priority="urgent" />);
    expect(screen.getByRole("img", { name: "Prioridade: Urgente" })).toBeInTheDocument();
  });

  it("applies the matching pulse class per priority", () => {
    const { rerender } = render(<PriorityDot priority="low" />);
    expect(screen.getByRole("img")).toHaveClass("pulse-low");

    rerender(<PriorityDot priority="urgent" />);
    expect(screen.getByRole("img")).toHaveClass("pulse-urgent");
  });
});
