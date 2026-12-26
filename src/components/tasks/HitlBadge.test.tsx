import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HitlBadge } from "./HitlBadge";

describe("HitlBadge", () => {
  it("renders 'HITL' by default", () => {
    render(<HitlBadge />);
    expect(screen.getByText("HITL")).toBeInTheDocument();
  });

  // pt-PT; "AI blocked" was English.
  it("renders 'Agente bloqueado' for the blocker variant", () => {
    render(<HitlBadge variant="blocker" />);
    expect(screen.getByText("Agente bloqueado")).toBeInTheDocument();
  });
});
