import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

// `TaskDetail` self-loads repos and attachments and offers archive; none of it is under test
// here (this file tests the tray), so the actions it reaches for are stubbed success-shaped —
// the same envelope contract SlideOver.test.tsx uses.
vi.mock("@/actions/archive", () => ({
  archiveTask: vi.fn(async () => ({ ok: true as const })),
  unarchiveTask: vi.fn(async () => ({ ok: true as const })),
}));

vi.mock("@/actions/project-repos", () => ({
  listProjectRepos: vi.fn(async () => ({ ok: true as const, repos: [] })),
}));

vi.mock("@/actions/attachments", () => ({
  listTaskAttachments: vi.fn(async () => ({ ok: true, attachments: [] })),
  signedAttachmentUrl: vi.fn(async () => ({ ok: true, url: null, thumbUrl: null })),
  createAttachmentUploadUrl: vi.fn(async () => ({ ok: false, error: { message: "stub" } })),
  commitAttachment: vi.fn(async () => ({ ok: true })),
  addUrlAttachment: vi.fn(async () => ({ ok: true, id: "att" })),
  deleteAttachment: vi.fn(async () => ({ ok: true })),
}));

// The tray's bulk bar writes through `BulkActions`, which reaches for these when the
// caller does not own an optimistic override.
const bulkUpdateTasks = vi.fn();
const bulkDeleteTasks = vi.fn();
const bulkRestoreTasks = vi.fn();
const setTaskStatus = vi.fn();

vi.mock("@/actions/tasks", () => ({
  bulkUpdateTasks,
  bulkDeleteTasks,
  bulkRestoreTasks,
  setTaskStatus,
}));

const { TaskList } = await import("./TaskList");
const { makeTask, projectId, taskId } = await import("@/lib/data/fixtures");
type TaskRow = import("@/lib/tasks/sort").TaskRow;
type TaskActions = import("./types").TaskActions;

const PROJECT = projectId(1);
const BETA = taskId(1); // open, high priority — urgency puts it first
const ALFA = taskId(2); // open, medium priority — title puts it first
const GAMMA = taskId(3); // done
const DELTA = taskId(4); // cancelled
const PARENT = taskId(5); // open, with two subtasks
const SUB_Z = taskId(6);
const SUB_A = taskId(7);

function fixtureTasks(): TaskRow[] {
  return [
    makeTask({ id: BETA, project_id: PROJECT, title: "Beta aberta", priority: "high" }),
    makeTask({ id: ALFA, project_id: PROJECT, title: "Alfa aberta", priority: "medium" }),
    makeTask({ id: GAMMA, project_id: PROJECT, title: "Gamma feita", status: "done" }),
    makeTask({ id: DELTA, project_id: PROJECT, title: "Delta cancelada", status: "cancelled" }),
    makeTask({ id: PARENT, project_id: PROJECT, title: "Mãe", priority: "low" }),
    makeTask({ id: SUB_Z, project_id: PROJECT, parent_task_id: PARENT, title: "Zebra" }),
    makeTask({ id: SUB_A, project_id: PROJECT, parent_task_id: PARENT, title: "Abelha" }),
  ];
}

function makeActions(): TaskActions {
  return {
    update: vi.fn(),
    setStatus: vi.fn(),
    remove: vi.fn(),
    addSubtask: vi.fn(),
  };
}

const onSelectTask = vi.fn();

function renderList(
  tasks: readonly TaskRow[] = fixtureTasks(),
  props: { selectedTaskId?: string | null; actions?: TaskActions } = {},
) {
  return render(
    <TaskList
      tasks={tasks}
      agents={[]}
      actions={props.actions ?? makeActions()}
      selectedTaskId={props.selectedTaskId ?? null}
      onSelectTask={onSelectTask}
    />,
  );
}

const trayTitles = (): string[] =>
  within(screen.getByTestId("task-list"))
    .getAllByTestId("task-item")
    .map((row) => row.textContent ?? "");

const closedToggle = (): HTMLElement => screen.getByTestId("task-list-closed-toggle");

beforeEach(() => {
  vi.clearAllMocks();
  bulkUpdateTasks.mockResolvedValue({ ok: true });
  bulkDeleteTasks.mockResolvedValue({ ok: true, ids: [] });
  bulkRestoreTasks.mockResolvedValue({ ok: true });
  setTaskStatus.mockResolvedValue({ ok: true });
});

describe("TaskList — row meta", () => {
  it("names the assignee as the master list does, on the line under the title", () => {
    const agentId = "aaaaaaaa-0000-4000-8000-0000000000aa";
    render(
      <TaskList
        tasks={[
          makeTask({
            id: PARENT,
            project_id: PROJECT,
            title: "Rever o contrato",
            assignee_type: "ai",
            assignee_id: agentId,
          }),
        ]}
        agents={[{ id: agentId, name: "Hermes Dev", slug: "dev", kind: "ai" }]}
        actions={makeActions()}
        selectedTaskId={null}
        onSelectTask={onSelectTask}
      />,
    );

    expect(screen.getByTestId("task-assignee")).toHaveTextContent("Hermes Dev");
    expect(screen.queryByText("Agente")).not.toBeInTheDocument();
    expect(screen.getByTestId("task-item-meta")).toHaveClass("basis-full");
  });
});

describe("TaskList — pending tray vs closed section", () => {
  it("keeps done and cancelled roots out of the pending tray", () => {
    renderList();

    const tray = screen.getByTestId("task-list");
    expect(within(tray).getAllByTestId("task-item")).toHaveLength(3); // Beta, Alfa, Mãe
    expect(within(tray).queryByText("Gamma feita")).not.toBeInTheDocument();
    expect(within(tray).queryByText("Delta cancelada")).not.toBeInTheDocument();
    expect(screen.queryByTestId("task-list-closed-items")).not.toBeInTheDocument();
  });

  it("collects the closed roots in a collapsed section with a count", () => {
    renderList();

    expect(closedToggle()).toHaveTextContent("Concluídas (2)");
    expect(closedToggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("expands and collapses the section on its toggle", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(closedToggle());
    expect(closedToggle()).toHaveAttribute("aria-expanded", "true");
    const closed = screen.getByTestId("task-list-closed-items");
    expect(within(closed).getAllByTestId("task-item")).toHaveLength(2);

    await user.click(closedToggle());
    expect(screen.queryByTestId("task-list-closed-items")).not.toBeInTheDocument();
  });

  it("auto-expands when the selected task is a closed root (deep link)", () => {
    renderList(fixtureTasks(), { selectedTaskId: GAMMA });

    expect(closedToggle()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("task-list-closed-items")).toBeInTheDocument();
    expect(screen.getByTestId("task-detail")).toHaveAccessibleName("Detalhe: Gamma feita");
  });

  it("lets the reader collapse the section again while a closed task stays selected", async () => {
    const user = userEvent.setup();
    renderList(fixtureTasks(), { selectedTaskId: GAMMA });

    await user.click(closedToggle());

    expect(screen.queryByTestId("task-list-closed-items")).not.toBeInTheDocument();
  });

  it("re-expands when a different closed task is deep-linked after a collapse", async () => {
    const user = userEvent.setup();
    const { rerender } = renderList(fixtureTasks(), { selectedTaskId: GAMMA });

    await user.click(closedToggle());
    expect(screen.queryByTestId("task-list-closed-items")).not.toBeInTheDocument();

    rerender(
      <TaskList
        tasks={fixtureTasks()}
        agents={[]}
        actions={makeActions()}
        selectedTaskId={DELTA}
        onSelectTask={onSelectTask}
      />,
    );

    expect(screen.getByTestId("task-list-closed-items")).toBeInTheDocument();
    expect(screen.getByTestId("task-detail")).toHaveAccessibleName("Detalhe: Delta cancelada");
  });

  it("says when nothing is pending but keeps the closed section reachable", () => {
    renderList([
      makeTask({ id: GAMMA, project_id: PROJECT, title: "Gamma feita", status: "done" }),
    ]);

    // The kit's empty state, and it points at the closed section.
    expect(screen.getByTestId("task-list-open-empty")).toHaveTextContent("Nada pendente");
    expect(screen.getByTestId("task-list-open-empty")).toHaveTextContent("Concluídas");
    expect(closedToggle()).toHaveTextContent("Concluídas (1)");
  });

  it("a task whose status becomes done leaves the tray for the closed section", () => {
    const { rerender } = renderList();
    expect(within(screen.getByTestId("task-list")).getAllByTestId("task-item")).toHaveLength(3);

    // What the panel's optimistic patch does: the same tasks, Beta now `done`.
    rerender(
      <TaskList
        tasks={fixtureTasks().map((task) =>
          task.id === BETA ? { ...task, status: "done" as const } : task,
        )}
        agents={[]}
        actions={makeActions()}
        selectedTaskId={null}
        onSelectTask={onSelectTask}
      />,
    );

    expect(within(screen.getByTestId("task-list")).getAllByTestId("task-item")).toHaveLength(2);
    expect(closedToggle()).toHaveTextContent("Concluídas (3)");
  });

  it("renders no section at all while nothing is closed", () => {
    renderList([makeTask({ id: BETA, project_id: PROJECT, title: "Beta aberta" })]);

    expect(screen.queryByTestId("task-list-closed")).not.toBeInTheDocument();
  });

  it("keeps the empty-project message", () => {
    renderList([]);

    // What will appear here, and how the first one gets here.
    expect(screen.getByTestId("task-list-empty")).toHaveTextContent(
      "Ainda não há tarefas neste projeto",
    );
    expect(screen.getByTestId("task-list-empty")).toHaveTextContent("uma por linha");
  });
});

describe("TaskList — display order", () => {
  it("opens on the absolute-urgency contract order", () => {
    renderList();

    const titles = trayTitles();
    expect(titles[0]).toContain("Beta aberta"); // high beats medium and low
    expect(titles[1]).toContain("Alfa aberta");
    expect(titles[2]).toContain("Mãe");
  });

  it("sorts the tray A→Z when 'Nome' is chosen", async () => {
    const user = userEvent.setup();
    renderList();

    await user.selectOptions(screen.getByTestId("task-list-sort"), "title");

    const titles = trayTitles();
    expect(titles[0]).toContain("Alfa aberta");
    expect(titles[1]).toContain("Beta aberta");
    expect(titles[2]).toContain("Mãe");
  });

  it("sorts the closed section with the same mode", async () => {
    const user = userEvent.setup();
    renderList();

    await user.selectOptions(screen.getByTestId("task-list-sort"), "title");
    await user.click(closedToggle());

    const titles = within(screen.getByTestId("task-list-closed-items"))
      .getAllByTestId("task-item")
      .map((row) => row.textContent ?? "");
    expect(titles[0]).toContain("Delta cancelada");
    expect(titles[1]).toContain("Gamma feita");
  });

  it("sorts subtask buckets with the same mode", async () => {
    const user = userEvent.setup();
    renderList(fixtureTasks(), { selectedTaskId: PARENT });

    // Urgency keeps insertion order for the tied pair; title must reorder it.
    await user.selectOptions(screen.getByTestId("task-list-sort"), "title");

    const detail = screen.getByTestId("task-detail");
    const subtasks = within(detail).getAllByTestId("task-item");
    expect(subtasks[0]).toHaveTextContent("Abelha");
    expect(subtasks[1]).toHaveTextContent("Zebra");
  });

  it("offers every sort mode in pt-PT", () => {
    renderList();

    const labels = Array.from(screen.getByTestId("task-list-sort").querySelectorAll("option")).map(
      (option) => option.textContent,
    );

    expect(labels).toEqual([
      "Urgência",
      "Nome (A–Z)",
      "Criação (recentes)",
      "Atualização (recentes)",
      "Prazo (mais próximo)",
    ]);
  });
});

describe("TaskList — multi-select and the bulk bar", () => {
  it("trails every root row with a select checkbox", () => {
    renderList();

    // Three open roots render; the closed section is collapsed, so its rows do not.
    expect(screen.getAllByTestId("task-item-select")).toHaveLength(3);
  });

  it("raises the bulk bar with a count when rows are checked, without opening the detail", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(screen.getByRole("checkbox", { name: "Selecionar Beta aberta" }));
    await user.click(screen.getByRole("checkbox", { name: "Selecionar Alfa aberta" }));

    expect(screen.getByTestId("task-list-selection")).toHaveTextContent("2 selecionadas");
    expect(screen.getByTestId("bulk-actions")).toBeInTheDocument();
    expect(onSelectTask).not.toHaveBeenCalled();
    expect(screen.queryByTestId("task-detail")).not.toBeInTheDocument();
  });

  it("selects every pending root — and no closed one — from select-all", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(screen.getByTestId("task-list-select-all"));

    expect(screen.getByTestId("task-list-selection")).toHaveTextContent("3 selecionadas");
  });

  it("clears the selection with 'limpar'", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(screen.getByTestId("task-list-select-all"));
    await user.click(screen.getByRole("button", { name: "Limpar seleção" }));

    expect(screen.queryByTestId("task-list-selection")).not.toBeInTheDocument();
  });

  it("bulk-changes the status of the checked set through the server action", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(screen.getByRole("checkbox", { name: "Selecionar Beta aberta" }));
    await user.click(screen.getByRole("checkbox", { name: "Selecionar Alfa aberta" }));
    await user.selectOptions(screen.getByLabelText("Alterar estado"), "done");

    await waitFor(() =>
      expect(bulkUpdateTasks).toHaveBeenCalledWith([BETA, ALFA], { status: "done" }),
    );
    // A successful apply drops the selection.
    await waitFor(() =>
      expect(screen.queryByTestId("task-list-selection")).not.toBeInTheDocument(),
    );
  });

  it("prefers the panel's optimistic override when it owns one", async () => {
    const user = userEvent.setup();
    const bulkApply = vi.fn(async () => ({ ok: true as const }));
    renderList(fixtureTasks(), { actions: { ...makeActions(), bulkApply } });

    await user.click(screen.getByRole("checkbox", { name: "Selecionar Beta aberta" }));
    await user.selectOptions(screen.getByLabelText("Alterar estado"), "in_progress");

    await waitFor(() => expect(bulkApply).toHaveBeenCalledWith([BETA], { status: "in_progress" }));
    expect(bulkUpdateTasks).not.toHaveBeenCalled();
  });

  it("keeps the selection when the bulk apply fails", async () => {
    const user = userEvent.setup();
    bulkUpdateTasks.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "boom" },
    });
    renderList();

    await user.click(screen.getByRole("checkbox", { name: "Selecionar Beta aberta" }));
    await user.selectOptions(screen.getByLabelText("Alterar estado"), "done");

    await waitFor(() => expect(bulkUpdateTasks).toHaveBeenCalled());
    expect(screen.getByTestId("task-list-selection")).toHaveTextContent("1 selecionada");
  });

  it("offers closed rows for selection too, so a batch can be reopened", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(closedToggle());
    await user.click(
      within(screen.getByTestId("task-list-closed-items")).getByRole("checkbox", {
        name: "Selecionar Gamma feita",
      }),
    );

    expect(screen.getByTestId("task-list-selection")).toHaveTextContent("1 selecionada");
  });

  it("prunes a task that left the panel out of the selection", async () => {
    const user = userEvent.setup();
    const { rerender } = renderList();

    await user.click(screen.getByRole("checkbox", { name: "Selecionar Beta aberta" }));
    await user.click(screen.getByRole("checkbox", { name: "Selecionar Alfa aberta" }));
    expect(screen.getByTestId("task-list-selection")).toHaveTextContent("2 selecionadas");

    // Beta was deleted elsewhere; its id must not stay in the bulk set.
    rerender(
      <TaskList
        tasks={fixtureTasks().filter((task) => task.id !== BETA)}
        agents={[]}
        actions={makeActions()}
        selectedTaskId={null}
        onSelectTask={onSelectTask}
      />,
    );

    expect(screen.getByTestId("task-list-selection")).toHaveTextContent("1 selecionada");
  });
});
