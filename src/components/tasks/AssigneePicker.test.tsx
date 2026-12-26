import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AssigneePicker, type AssigneeAgent } from "./AssigneePicker";

const AGENTS: readonly AssigneeAgent[] = [
  { id: "human-1", name: "Alex", slug: "owner", kind: "human" },
  { id: "ai-1", name: "dev", slug: "dev", kind: "ai" },
  { id: "ai-2", name: "ops", slug: "ops", kind: "ai" },
];

describe("AssigneePicker", () => {
  it("groups humans and AI agents into their own optgroups", () => {
    render(<AssigneePicker agents={AGENTS} value={null} onChange={vi.fn()} />);

    const select = screen.getByTestId("assignee-picker") as HTMLSelectElement;
    const groups = select.querySelectorAll("optgroup");
    expect(groups).toHaveLength(2);
    // pt-PT group names, and the agent's name without an "AI · " prefix.
    expect(groups[0]?.getAttribute("label")).toBe("Pessoas");
    expect(groups[1]?.getAttribute("label")).toBe("Agentes");

    expect(screen.getByRole("option", { name: "Alex" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "dev" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "ops" })).toBeInTheDocument();
  });

  it("shows the 'Sem atribuição' option by default and hides it when disallowed", () => {
    const { rerender } = render(<AssigneePicker agents={AGENTS} value={null} onChange={vi.fn()} />);
    expect(screen.getByRole("option", { name: "Sem atribuição" })).toBeInTheDocument();

    rerender(
      <AssigneePicker agents={AGENTS} value={null} onChange={vi.fn()} allowUnassigned={false} />,
    );
    expect(screen.queryByRole("option", { name: "Sem atribuição" })).not.toBeInTheDocument();
  });

  it("calls onChange with the agent id, and null for the unassigned option", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<AssigneePicker agents={AGENTS} value={null} onChange={onChange} />);

    await user.selectOptions(screen.getByTestId("assignee-picker"), "ai-1");
    expect(onChange).toHaveBeenCalledWith("ai-1");

    onChange.mockClear();
    await user.selectOptions(screen.getByTestId("assignee-picker"), "Sem atribuição");
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("reflects the selected value", () => {
    render(<AssigneePicker agents={AGENTS} value="ai-2" onChange={vi.fn()} />);
    expect(screen.getByTestId("assignee-picker")).toHaveValue("ai-2");
  });

  it("omits an empty optgroup", () => {
    render(
      <AssigneePicker
        agents={AGENTS.filter((agent) => agent.kind === "ai")}
        value={null}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByText("Pessoas")).not.toBeInTheDocument();
  });
});
