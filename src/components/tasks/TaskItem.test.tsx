import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { TaskRow } from "@/lib/tasks/sort";
import { TaskItem } from "./TaskItem";

// The opt-in complete toggle writes through this action.
const { setTaskStatus } = vi.hoisted(() => ({
  setTaskStatus: vi.fn(async () => ({ ok: true as const })),
}));

vi.mock("@/actions/tasks", () => ({ setTaskStatus }));

function task(overrides: Partial<TaskRow> = {}): TaskRow {
  return {
    id: "t1",
    project_id: null,
    parent_task_id: null,
    title: "Rever contrato",
    description_md: "",
    status: "todo",
    priority: "medium",
    is_ai_blocker: false,
    assignee_type: "human",
    assignee_id: null,
    repo_id: null,
    created_by: null,
    edited_by: null,
    origin: "ui",
    source: null,
    external_ref: null,
    idempotency_key: null,
    deadline_at: null,
    started_at: null,
    completed_at: null,
    sort_order: 0,
    metadata: {},
    result_md: null,
    archived_at: null,
    deleted_at: null,
    created_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("TaskItem", () => {
  it("renders the HITL badge when is_ai_blocker is true", () => {
    render(<TaskItem task={task({ is_ai_blocker: true })} />);
    expect(screen.getByText("HITL")).toBeInTheDocument();
  });

  it("does not render the HITL badge when is_ai_blocker is false", () => {
    render(<TaskItem task={task({ is_ai_blocker: false })} />);
    expect(screen.queryByText("HITL")).not.toBeInTheDocument();
  });

  it("renders the title and status", () => {
    render(<TaskItem task={task({ title: "Preparar demo", status: "review" })} />);
    expect(screen.getByText("Preparar demo")).toBeInTheDocument();
    expect(screen.getByText("Em revisão")).toBeInTheDocument();
  });

  it("calls onSelect with the task when the row is activated", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const t = task();
    render(<TaskItem task={t} onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: "Tarefa: Rever contrato — A fazer" }));

    expect(onSelect).toHaveBeenCalledWith(t);
  });

  it("is not a button when onSelect is not provided", () => {
    render(<TaskItem task={task()} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("applies the compact variant", () => {
    render(<TaskItem task={task()} variant="compact" />);
    expect(screen.getByTestId("task-item")).toHaveAttribute("data-variant", "compact");
  });

  /* --------------------------------- chips --------------------------------- */

  it("hides the empty assignee and deadline chips, keeping the status pill", () => {
    render(<TaskItem task={task({ assignee_type: "unassigned", deadline_at: null })} />);

    expect(screen.queryByText("Sem atribuição")).not.toBeInTheDocument();
    expect(screen.queryByText("sem prazo")).not.toBeInTheDocument();
    expect(screen.getByText("A fazer")).toBeInTheDocument();
  });

  it("renders the assignee chip and the deadline bar when they are set", () => {
    render(
      <TaskItem
        task={task({ assignee_type: "ai", deadline_at: "2026-06-03T00:00:00.000Z" })}
        now={new Date("2026-06-02T00:00:00.000Z")}
      />,
    );

    // The assignee is plain text, "para Agente".
    expect(screen.getByText("Agente")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Prazo" })).toBeInTheDocument();
  });

  it("shows the subtask chip with a done/total count", () => {
    render(<TaskItem task={task()} subtaskCount={3} subtaskDone={2} />);

    const chip = screen.getByTestId("task-subtasks");
    // Plain figures, no "⌗" glyph.
    expect(chip).toHaveTextContent("2/3");
    expect(chip).not.toHaveTextContent("⌗");
    expect(chip).toHaveTextContent("2 de 3 subtarefas feitas");
    expect(chip).toHaveAttribute("title", "2 de 3 subtarefas feitas");
  });

  it("omits the subtask chip when the task has no subtasks", () => {
    render(<TaskItem task={task()} subtaskCount={0} />);
    expect(screen.queryByTestId("task-subtasks")).not.toBeInTheDocument();

    render(<TaskItem task={task()} />);
    expect(screen.queryByTestId("task-subtasks")).not.toBeInTheDocument();
  });

  /* --------------------------- the complete toggle -------------------------- */

  it("has no complete checkbox unless completeToggle is set", () => {
    render(<TaskItem task={task()} />);
    expect(screen.queryByTestId("task-item-complete")).not.toBeInTheDocument();
  });

  it("renders the round complete checkbox at the end of the row and ticks without opening it", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const t = task();
    render(<TaskItem task={t} onSelect={onSelect} completeToggle />);

    const checkbox = screen.getByRole("checkbox", { name: "Concluir Rever contrato" });
    const row = screen.getByTestId("task-item");
    // Completion trails the row, and its shape is the round one.
    expect(row.lastElementChild?.contains(checkbox)).toBe(true);
    expect(checkbox).toHaveClass("torrelume-complete-toggle");
    // The square selection box is not rendered unless asked for.
    expect(screen.queryByTestId("task-item-select")).not.toBeInTheDocument();

    await user.click(checkbox);
    await waitFor(() => expect(setTaskStatus).toHaveBeenCalledWith(t.id, "done"));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("hands an optimistic write through instead of calling the action", async () => {
    const user = userEvent.setup();
    const onToggleComplete = vi.fn();
    render(<TaskItem task={task()} completeToggle onToggleComplete={onToggleComplete} />);

    await user.click(screen.getByTestId("task-item-complete"));

    expect(onToggleComplete).toHaveBeenCalledTimes(1);
    expect(setTaskStatus).not.toHaveBeenCalled();
  });

  it("marks a draft row (temp id) as optimistic", () => {
    render(<TaskItem task={task({ id: "optimistic:abc" })} />);

    expect(screen.getByTestId("task-item")).toHaveAttribute("data-optimistic", "1");
  });

  it("carries no optimistic mark once the server knows the row", () => {
    render(<TaskItem task={task()} />);

    expect(screen.getByTestId("task-item")).not.toHaveAttribute("data-optimistic");
  });

  it("leads with the square select box and trails with the round complete one", async () => {
    const user = userEvent.setup();
    const onToggleSelect = vi.fn();
    const t = task();
    render(
      <TaskItem
        task={t}
        completeToggle
        selectable
        selected={false}
        onToggleSelect={onToggleSelect}
      />,
    );

    const row = screen.getByTestId("task-item");
    const select = screen.getByTestId("task-item-select");
    const complete = screen.getByTestId("task-item-complete");
    // Square select leads, round completion trails — the shapes, not the positions, tell them apart.
    expect(row.firstElementChild?.contains(select)).toBe(true);
    expect(select).toHaveClass("accent-teal");
    expect(row.lastElementChild?.contains(complete)).toBe(true);
    expect(complete).toHaveClass("torrelume-complete-toggle");

    await user.click(select);
    expect(onToggleSelect).toHaveBeenCalledTimes(1);
  });
  it("a finished task shows no 'atrasada' in the row, only its status", () => {
    render(
      <TaskItem
        task={task({
          status: "done",
          deadline_at: "2026-06-02T00:00:00.000Z",
          completed_at: "2026-06-04T10:00:00.000Z",
        })}
        now={new Date("2026-06-20T00:00:00.000Z")}
      />,
    );

    expect(screen.queryByText(/atrasada/)).not.toBeInTheDocument();
    expect(screen.getByText("concluída a 4 jun")).toBeInTheDocument();
  });
  it("both boxes sit in a label that is their 32 px / 44 px hit area, and the label ticks", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onToggleSelect = vi.fn();
    const onToggleComplete = vi.fn();
    render(
      <TaskItem
        task={task()}
        onSelect={onSelect}
        completeToggle
        onToggleComplete={onToggleComplete}
        selectable
        onToggleSelect={onToggleSelect}
      />,
    );

    const selectLabel = screen.getByTestId("task-item-select").closest("label");
    const completeLabel = screen.getByTestId("task-item-complete").closest("label");
    for (const label of [selectLabel, completeLabel]) {
      expect(label).toHaveClass("touch-hit", "row-box-hit");
    }

    // A click on the label (its hit area outside the painted box) ticks; it never opens the task.
    await user.click(completeLabel!);
    expect(onToggleComplete).toHaveBeenCalledTimes(1);
    await user.click(selectLabel!);
    expect(onToggleSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });
  it("leaves out the pill of the list's own status, keeps any other", () => {
    const { unmount } = render(<TaskItem task={task({ status: "inbox" })} contextStatus="inbox" />);
    expect(screen.queryByText("Por triar")).not.toBeInTheDocument();
    unmount();

    render(<TaskItem task={task({ status: "blocked" })} contextStatus="inbox" />);
    expect(screen.getByText("Bloqueada")).toBeInTheDocument();
  });
  it("the meta takes its own line under the title, short title or long", () => {
    render(<TaskItem task={task({ title: "Curta" })} />);
    expect(screen.getByTestId("task-item-meta")).toHaveClass("basis-full");
  });

  it("names the assignee when the caller knows the name, the kind otherwise", () => {
    const { unmount } = render(
      <TaskItem task={task({ assignee_type: "ai" })} assigneeName="Hermes Dev" />,
    );
    expect(screen.getByTestId("task-assignee")).toHaveTextContent("Hermes Dev");
    unmount();

    render(<TaskItem task={task({ assignee_type: "ai" })} />);
    expect(screen.getByTestId("task-assignee")).toHaveTextContent("Agente");
  });
});
