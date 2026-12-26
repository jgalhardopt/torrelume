import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AssigneeChip } from "./AssigneeChip";

describe("AssigneeChip", () => {
  // Plain text "para …", the kit's `ASSIGNEE_TYPE_LABEL` words, and the
  // name alone when there is one (no "AI · dev" join).
  it("renders the pt-PT label for the assignee kind", () => {
    render(<AssigneeChip assigneeType="human" />);
    expect(screen.getByText("Pessoa")).toBeInTheDocument();
    expect(screen.getByText("para")).toBeInTheDocument();
  });

  it("renders the name when given, agents in orange", () => {
    render(<AssigneeChip assigneeType="ai" name="dev" />);
    expect(screen.getByText("dev")).toHaveClass("text-orange");
  });

  it("renders the unassigned label for none", () => {
    render(<AssigneeChip assigneeType="unassigned" />);
    expect(screen.getByText("Sem atribuição")).toBeInTheDocument();
  });
});
