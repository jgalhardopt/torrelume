/**
 * One task list for the owner and the agents: every row says who created it, and the panel's
 * "Todos / Só meus / Só agentes" filter narrows the roots without changing the order.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/actions/archive", () => ({ archiveTask: vi.fn(), unarchiveTask: vi.fn() }));
vi.mock("@/actions/project-repos", () => ({
  listProjectRepos: vi.fn(async () => ({ ok: true, repos: [] })),
}));
vi.mock("@/actions/attachments", () => ({
  listTaskAttachments: vi.fn(async () => ({ ok: true, attachments: [] })),
  signedAttachmentUrl: vi.fn(),
  createAttachmentUploadUrl: vi.fn(),
  commitAttachment: vi.fn(),
  addUrlAttachment: vi.fn(),
  deleteAttachment: vi.fn(),
}));
vi.mock("@/actions/tasks", () => ({
  bulkUpdateTasks: vi.fn(),
  bulkDeleteTasks: vi.fn(),
  bulkRestoreTasks: vi.fn(),
  setTaskStatus: vi.fn(),
}));

const { TaskList } = await import("./TaskList");
const { makeTask, projectId, taskId } = await import("@/lib/data/fixtures");

const P = projectId(1);
const TASKS = [
  makeTask({
    id: taskId(1),
    project_id: P,
    title: "Minha urgente",
    origin: "ui",
    priority: "urgent",
  }),
  makeTask({
    id: taskId(2),
    project_id: P,
    title: "Do builder",
    origin: "mcp",
    source: "agent:builder-1",
    priority: "high",
  }),
  makeTask({
    id: taskId(3),
    project_id: P,
    title: "Do Atlas",
    origin: "webhook",
    source: "atlas",
    priority: "medium",
  }),
  makeTask({
    id: taskId(4),
    project_id: P,
    title: "Do convidado",
    origin: "share",
    priority: "low",
  }),
  makeTask({
    id: taskId(5),
    project_id: P,
    title: "Minha com subtarefa de agente",
    origin: "ui",
    priority: "low",
  }),
  makeTask({
    id: taskId(6),
    project_id: P,
    parent_task_id: taskId(5),
    title: "Sub do revisor",
    origin: "mcp",
    source: "agent:reviewer",
  }),
];
const NO_OP = { update: vi.fn(), setStatus: vi.fn(), remove: vi.fn(), addSubtask: vi.fn() };

const titles = () =>
  screen
    .getAllByTestId("task-item")
    .map((row) => within(row).getByRole("button", { name: /Tarefa:/ }).textContent);

describe("TaskList — who created it", () => {
  it("every row names its creator", () => {
    render(
      <TaskList
        tasks={TASKS}
        agents={[]}
        actions={NO_OP}
        selectedTaskId={null}
        onSelectTask={vi.fn()}
      />,
    );
    const creators = screen
      .getAllByTestId("task-creator")
      .map((chip) => chip.getAttribute("data-creator"));
    expect(creators).toEqual(["owner", "agent", "atlas", "guest", "owner"]);
    expect(screen.getAllByTestId("task-creator")[0]).toHaveTextContent("Criada por Alex");
    expect(screen.getAllByTestId("task-creator")[1]).toHaveAttribute(
      "title",
      "Criada pelo agente builder-1",
    );
  });

  it("Só meus / Só agentes narrow the roots, Todos brings them back, the order never changes", async () => {
    const user = userEvent.setup();
    render(
      <TaskList
        tasks={TASKS}
        agents={[]}
        actions={NO_OP}
        selectedTaskId={null}
        onSelectTask={vi.fn()}
      />,
    );
    const all = titles();
    expect(all).toEqual([
      "Minha urgente",
      "Do builder",
      "Do Atlas",
      "Do convidado",
      "Minha com subtarefa de agente",
    ]);
    expect(screen.getByTestId("task-list-creator-all")).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByTestId("task-list-creator-mine"));
    expect(titles()).toEqual(["Minha urgente", "Minha com subtarefa de agente"]);

    // A root stays when one of its subtasks matches: the agent's sub-task is never orphaned.
    await user.click(screen.getByTestId("task-list-creator-agents"));
    expect(titles()).toEqual(["Do builder", "Do Atlas", "Minha com subtarefa de agente"]);

    await user.click(screen.getByTestId("task-list-creator-all"));
    expect(titles()).toEqual(all);
  });

  it("an empty filtered tray says whose work is missing", async () => {
    const user = userEvent.setup();
    render(
      <TaskList
        tasks={TASKS.slice(0, 1)}
        agents={[]}
        actions={NO_OP}
        selectedTaskId={null}
        onSelectTask={vi.fn()}
      />,
    );
    await user.click(screen.getByTestId("task-list-creator-agents"));
    expect(screen.getByTestId("task-list-open-empty")).toHaveTextContent("criado por agentes");
  });
});
