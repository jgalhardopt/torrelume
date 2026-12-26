import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fileTaskIntoProject = vi.fn(async () => ({ ok: true as const }));
const createTask = vi.fn(async () => ({ ok: true as const, id: "new-task" }));
// Rows carry the complete toggle.
const setTaskStatus = vi.fn(async () => ({ ok: true as const }));

const listTaskApprovals = vi.fn();
const decideTaskApproval = vi.fn(async (_input: unknown) => ({ ok: true as const }));
vi.mock("@/actions/approvals", () => ({ listTaskApprovals, decideTaskApproval }));
vi.mock("@/actions/projects", () => ({ fileTaskIntoProject }));
vi.mock("@/actions/tasks", () => ({ createTask, setTaskStatus }));

const { askForNewTask } = await import("./new-task");
const { InboxDrawer } = await import("./InboxDrawer");
const { makeProject, makeTask, projectId, taskId } = await import("@/lib/data/fixtures");
type ProjectRow = import("@/lib/data/types").ProjectRow;
type TaskRow = import("@/lib/tasks/sort").TaskRow;

const PROJECT_A = makeProject({ id: projectId(1), name: "Example Studio" });
const PROJECT_B = makeProject({ id: projectId(2), name: "Atlas" });
const PROJECTS: readonly ProjectRow[] = [PROJECT_A, PROJECT_B];

const FILED = makeTask({ id: taskId(1), project_id: projectId(1), title: "Já tem projeto" });
const INBOX_ONE = makeTask({ id: taskId(2), project_id: null, title: "Rever contrato" });
const INBOX_TWO = makeTask({
  id: taskId(3),
  project_id: null,
  title: "Ligar ao fornecedor",
  priority: "high",
});
const TASKS: readonly TaskRow[] = [FILED, INBOX_ONE, INBOX_TWO];

beforeEach(() => {
  vi.clearAllMocks();
  fileTaskIntoProject.mockResolvedValue({ ok: true });
});

describe("InboxDrawer", () => {
  it("lists only the unfiled tasks", () => {
    render(<InboxDrawer tasks={TASKS} projects={PROJECTS} onClose={vi.fn()} />);

    expect(screen.getByText("Rever contrato")).toBeInTheDocument();
    expect(screen.getByText("Ligar ao fornecedor")).toBeInTheDocument();
    expect(screen.queryByText("Já tem projeto")).not.toBeInTheDocument();
  });

  it("one card per task, with its move controls inside, and no inbox pill", () => {
    const inboxTask = { ...INBOX_ONE, status: "inbox" as const };
    render(<InboxDrawer tasks={[inboxTask]} projects={PROJECTS} onClose={vi.fn()} />);

    const item = screen.getByTestId("inbox-item");
    expect(item).toHaveClass("border", "rounded-panel");
    expect(within(item).getByTestId("task-item")).toHaveAttribute("data-surface", "row");
    expect(within(item).getByLabelText('Projeto para "Rever contrato"')).toBeInTheDocument();
    expect(within(item).getByRole("button", { name: "Mover para projeto…" })).toBeInTheDocument();
    // It is the inbox: the status is the drawer's title, not a pill on every row.
    expect(within(item).queryByText("Por triar")).not.toBeInTheDocument();
  });

  it("puts the cursor in the title when it was opened to write a task, once", () => {
    askForNewTask();
    const first = render(<InboxDrawer tasks={TASKS} projects={PROJECTS} onClose={vi.fn()} />);
    expect(screen.getByPlaceholderText("Título da tarefa")).toHaveFocus();
    first.unmount();
    render(<InboxDrawer tasks={TASKS} projects={PROJECTS} onClose={vi.fn()} />);
    expect(screen.getByPlaceholderText("Título da tarefa")).not.toHaveFocus();
  });

  it("decides an unfiled request from its card, with the context next to it", async () => {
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
    const asked = { ...INBOX_ONE, is_ai_blocker: true, description_md: "Onze visitantes ouviram." };
    render(<InboxDrawer tasks={[asked, INBOX_TWO]} projects={PROJECTS} onClose={vi.fn()} />);

    expect(await screen.findByRole("button", { name: "Calma" })).toBeInTheDocument();
    expect(screen.getByText("Onze visitantes ouviram.")).toBeInTheDocument();
    expect(listTaskApprovals).toHaveBeenCalledTimes(1);
  });

  it("shows the pt-PT empty state when there is nothing to file", () => {
    render(<InboxDrawer tasks={[FILED]} projects={PROJECTS} onClose={vi.fn()} />);

    expect(screen.getByTestId("inbox-empty")).toHaveTextContent("Nada por triar");
    expect(screen.queryByTestId("inbox-list")).not.toBeInTheDocument();
  });

  it("files a task into the chosen project and removes it from the list", async () => {
    const user = userEvent.setup();
    render(<InboxDrawer tasks={TASKS} projects={PROJECTS} onClose={vi.fn()} />);

    const select = screen.getByLabelText('Projeto para "Rever contrato"');
    await user.selectOptions(select, PROJECT_B.id);

    const row = screen.getByText("Rever contrato").closest("li");
    expect(row).not.toBeNull();
    const fileButton = await within(row as HTMLElement).findByRole("button", {
      name: "Mover para projeto…",
    });
    await user.click(fileButton);

    await waitFor(() =>
      expect(fileTaskIntoProject).toHaveBeenCalledWith(INBOX_ONE.id, PROJECT_B.id),
    );
    await waitFor(() => expect(screen.queryByText("Rever contrato")).not.toBeInTheDocument());
    expect(screen.getByText("Ligar ao fornecedor")).toBeInTheDocument();
  });

  it("shows an inline error and keeps the task when filing has no project selected", async () => {
    const user = userEvent.setup();
    render(<InboxDrawer tasks={TASKS} projects={PROJECTS} onClose={vi.fn()} />);

    const row = screen.getByText("Rever contrato").closest("li") as HTMLElement;
    const fileButton = await within(row).findByRole("button", { name: "Mover para projeto…" });
    await user.click(fileButton);

    expect(await screen.findByRole("alert")).toHaveTextContent("Escolhe um projeto");
    expect(fileTaskIntoProject).not.toHaveBeenCalled();
    expect(screen.getByText("Rever contrato")).toBeInTheDocument();
  });

  it("creates a new inbox task with no project from the quick form", async () => {
    const user = userEvent.setup();
    render(<InboxDrawer tasks={TASKS} projects={PROJECTS} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText("Nova tarefa para a triagem"), "Verificar backup");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));

    await waitFor(() => expect(createTask).toHaveBeenCalledWith({ title: "Verificar backup" }));
  });

  // The asked task is found by id, not by its title.
  it("focuses the asked task by id, even when two tasks share its title", async () => {
    const twinA = makeTask({ id: taskId(7), project_id: null, title: "Rever contrato" });
    const twinB = makeTask({ id: taskId(8), project_id: null, title: "Rever contrato" });
    const onFocused = vi.fn();
    render(
      <InboxDrawer
        tasks={[twinA, twinB]}
        projects={PROJECTS}
        onClose={vi.fn()}
        focusTaskId={twinB.id}
        onFocused={onFocused}
      />,
    );

    const rows = await screen.findAllByTestId("inbox-item");
    const asked = rows.find((row) => row.dataset.taskId === twinB.id) as HTMLElement;
    await waitFor(() => expect(within(asked).getByRole("combobox")).toHaveFocus());
    expect(onFocused).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("inbox-missing-task")).not.toBeInTheDocument();
  });

  it("says so when the asked task is no longer in the inbox", async () => {
    const onFocused = vi.fn();
    render(
      <InboxDrawer
        tasks={TASKS}
        projects={PROJECTS}
        onClose={vi.fn()}
        focusTaskId={FILED.id}
        onFocused={onFocused}
      />,
    );

    expect(await screen.findByTestId("inbox-missing-task")).toHaveTextContent(
      "Essa tarefa já não está na triagem",
    );
    expect(onFocused).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("inbox-drawer")).toHaveFocus());
  });

  // A live region created with its text in it is often not announced: the region is in the
  // drawer empty first, and the sentence is put into it afterwards.
  it("announces a missing task through a status region that starts empty", async () => {
    render(
      <InboxDrawer tasks={TASKS} projects={PROJECTS} onClose={vi.fn()} focusTaskId={FILED.id} />,
    );

    const region = screen.getByTestId("inbox-status");
    expect(region).toHaveAttribute("role", "status");
    expect(region).toBeEmptyDOMElement();
    // The visible line is for the eye; the region is what a screen reader hears.
    expect(screen.getByTestId("inbox-missing-task")).toHaveAttribute("aria-hidden", "true");

    await waitFor(() =>
      expect(region).toHaveTextContent(
        "Essa tarefa já não está na triagem: foi movida para um projeto, arquivada ou apagada.",
      ),
    );
    expect(screen.getByTestId("inbox-status")).toBe(region);
  });

  it("keeps the status region empty when the asked task is there", async () => {
    const onFocused = vi.fn();
    render(
      <InboxDrawer
        tasks={TASKS}
        projects={PROJECTS}
        onClose={vi.fn()}
        focusTaskId={INBOX_ONE.id}
        onFocused={onFocused}
      />,
    );
    await waitFor(() => expect(onFocused).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.getByTestId("inbox-status")).toBeEmptyDOMElement();
  });

  it("names an agent assignee from the agent list", () => {
    const forAgent = makeTask({
      id: taskId(9),
      project_id: null,
      title: "Rever logs",
      assignee_type: "ai",
      assignee_id: "agent-1",
    });
    render(
      <InboxDrawer
        tasks={[forAgent]}
        projects={PROJECTS}
        onClose={vi.fn()}
        agents={[{ id: "agent-1", name: "Hermes Dev" }]}
      />,
    );

    const item = screen.getByTestId("inbox-item");
    expect(item).toHaveTextContent("Hermes Dev");
    expect(item).not.toHaveTextContent("para Agente");
  });
});
