import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { makeTask } from "@/lib/data/fixtures";
import type { TaskActions } from "./types";

const listTaskApprovals = vi.fn();
const decideTaskApproval = vi.fn(async (_input: unknown) => ({ ok: true as const }));
vi.mock("@/actions/approvals", () => ({ listTaskApprovals, decideTaskApproval }));
vi.mock("@/components/attachments", () => ({ AttachmentsPanel: () => null }));
// Subtask rows carry the complete toggle, which calls this action.
vi.mock("@/actions/tasks", () => ({
  setTaskStatus: vi.fn(async () => ({ ok: true as const })),
}));
// The detail pane loads the project's repos for the edit form and the delegate picker.
vi.mock("@/actions/project-repos", () => ({
  listProjectRepos: vi.fn(async () => ({ ok: true, repos: [] })),
}));

const { TaskDetail } = await import("./TaskDetail");
const { TaskForm } = await import("./TaskForm");

const actions: TaskActions = {
  update: vi.fn(),
  setStatus: vi.fn(),
  remove: vi.fn(),
  addSubtask: vi.fn(),
};

const PARENT = makeTask({ id: "parent", title: "Pai", project_id: "p" });
const CHILD = makeTask({
  id: "child",
  title: "Filha",
  project_id: "p",
  parent_task_id: "parent",
});

describe("TaskDetail", () => {
  it("renders the subtask list above the state control, under the description", () => {
    render(<TaskDetail task={PARENT} subtasks={[CHILD]} agents={[]} actions={actions} />);

    const subtasks = screen.getByText("Subtarefas (1)");
    const status = screen.getByLabelText("Estado");

    expect(
      subtasks.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe("TaskDetail, a task with a colleague's words", () => {
  const theirs = {
    ...PARENT,
    description_md: "Vê [o banco](https://phish.example.test/x)",
    edited_by: "ana",
  };

  it("says where a link goes, and leaves the owner's own as they are", () => {
    const { rerender } = render(
      <TaskDetail task={theirs} subtasks={[]} agents={[]} actions={actions} />,
    );
    expect(screen.getByText(/phish\.example\.test/)).toBeInTheDocument();
    rerender(
      <TaskDetail
        task={{ ...theirs, edited_by: null }}
        subtasks={[]}
        agents={[]}
        actions={actions}
      />,
    );
    expect(screen.queryByText(/phish\.example\.test/)).toBeNull();
  });
});

describe("TaskForm", () => {
  it("sends the title that was on screen along with a rewritten description", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(
      <TaskForm
        mode="edit"
        initial={{ title: "Como estava", description_md: "" }}
        agents={[]}
        onSubmit={onSubmit}
        onCancel={() => undefined}
      />,
    );
    await user.type(screen.getByLabelText("Descrição"), "nova");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    expect(onSubmit).toHaveBeenCalledWith({ title: "Como estava", description_md: "nova" });
  });
});

describe("TaskDetail — the agenda", () => {
  it("«Marcar na agenda» opens the agenda's new-event form for this task", () => {
    render(<TaskDetail task={PARENT} subtasks={[]} agents={[]} actions={actions} />);
    expect(screen.getByRole("link", { name: "Marcar na agenda" })).toHaveAttribute(
      "href",
      "/calendario?task=parent",
    );
  });

  it("is not offered on an archived task", () => {
    const archived = makeTask({ id: "old", project_id: "p", archived_at: "2026-12-01T00:00:00Z" });
    render(<TaskDetail task={archived} subtasks={[]} agents={[]} actions={actions} />);
    expect(screen.queryByRole("link", { name: "Marcar na agenda" })).toBeNull();
  });
});

describe("TaskDetail, a task waiting for a decision", () => {
  it("decides it in the panel with the agent's own option", async () => {
    listTaskApprovals.mockResolvedValue({
      ok: true,
      approvals: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          task_id: "x",
          question: "Que voz?",
          options: ["Calma", "Viva"],
          created_at: "2026-09-18T09:00:00.000Z",
        },
      ],
    });
    const user = userEvent.setup();
    render(
      <TaskDetail
        task={{ ...PARENT, is_ai_blocker: true }}
        subtasks={[]}
        agents={[]}
        actions={actions}
      />,
    );

    await user.click(await screen.findByRole("button", { name: "Viva" }));
    await waitFor(() =>
      expect(decideTaskApproval).toHaveBeenCalledWith(
        expect.objectContaining({ decision: "answered", answer_md: "Viva" }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId("task-approvals")).toBeNull());
  });

  it("asks for no approvals for a task that waits for nothing", () => {
    listTaskApprovals.mockClear();
    render(<TaskDetail task={PARENT} subtasks={[]} agents={[]} actions={actions} />);
    expect(listTaskApprovals).not.toHaveBeenCalled();
  });
});
