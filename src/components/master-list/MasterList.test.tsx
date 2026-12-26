import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const replace = vi.fn();
let currentParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => currentParams,
}));

// The URL is rewritten with `history.replaceState` (no RSC refetch); the assertions below keep
// reading the same `(url, { scroll: false })` shape.
vi.mock("@/lib/url/replace-url", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/url/replace-url")>()),
  replaceUrl: (url: string) => replace(url, { scroll: false }),
}));

// The archive is a server read, not part of the live snapshot.
type ListArchivedResult = import("@/actions/archive").ListArchivedResult;

const listArchivedTasks = vi.fn<() => Promise<ListArchivedResult>>(async () => ({
  ok: true,
  tasks: [],
}));
const unarchiveTask = vi.fn(async () => ({ ok: true as const }));
const purgeArchiveNow = vi.fn(async () => ({ ok: true as const, purged: 2, failed: 0 }));

vi.mock("@/actions/archive", () => ({ listArchivedTasks, purgeArchiveNow, unarchiveTask }));

// The row complete toggle calls `setTaskStatus`.
const setTaskStatus = vi.fn(async () => ({ ok: true as const }));
vi.mock("@/actions/tasks", () => ({ setTaskStatus }));

const { MasterList } = await import("./MasterList");
const { makeProject, makeSnapshot, makeTask, projectId, taskId } =
  await import("@/lib/data/fixtures");
const { taskFixtures } = await import("@/lib/tasks/fixtures");
const { sortByAbsoluteUrgency, sortTasks } = await import("@/lib/tasks/sort");

type GraphSnapshot = import("@/lib/data/types").GraphSnapshot;
type AgentOption = import("@/components/slide-over").AgentOption;

const AI = "aaaaaaaa-0000-4000-8000-000000000001";
const HUMAN = "aaaaaaaa-0000-4000-8000-000000000002";

const AGENTS: readonly AgentOption[] = [
  { id: AI, name: "dev", slug: "dev", kind: "ai" },
  { id: HUMAN, name: "Alex", slug: "owner", kind: "human" },
];

const FIXTURE_SNAPSHOT: GraphSnapshot = makeSnapshot({ tasks: taskFixtures });

function renderList(
  search: string,
  snapshot: GraphSnapshot = FIXTURE_SNAPSHOT,
  props: { onSelectionChange?: (ids: readonly string[]) => void } = {},
) {
  currentParams = new URLSearchParams(search);
  return render(<MasterList snapshot={snapshot} agents={AGENTS} {...props} />);
}

const rowIds = (): string[] =>
  screen
    .getAllByTestId("master-list-row")
    .map((row) => row.getAttribute("data-task-id") ?? "")
    .filter((id) => id.length > 0);

beforeEach(() => {
  vi.clearAllMocks();
});

/* -------------------------------------------------------------------------- */

describe("MasterList — default order", () => {
  it("renders every task in absolute-urgency order (docs/02, docs/03 §5)", () => {
    renderList("status=all");

    expect(rowIds()).toEqual(sortByAbsoluteUrgency(taskFixtures).map((task) => task.id));
  });

  it("puts the HITL task first even when a non-HITL task is more urgent by deadline", () => {
    const sorted = sortByAbsoluteUrgency(taskFixtures);
    renderList("status=all");

    const first = sorted[0];
    expect(first).toBeDefined();
    expect(first?.is_ai_blocker).toBe(true);
    expect(rowIds()[0]).toBe(first?.id);
  });
});

describe("MasterList — filters", () => {
  it("defaults to open work (no done/cancelled rows)", () => {
    renderList("");

    const open = taskFixtures.filter(
      (task) => task.status !== "done" && task.status !== "cancelled",
    );
    expect(rowIds()).toHaveLength(open.length);
    expect(rowIds()).not.toContain(taskFixtures.find((task) => task.status === "done")?.id);
  });

  it("reduces the rows to HITL only", () => {
    renderList("status=all&hitl=1");

    const hitl = taskFixtures.filter((task) => task.is_ai_blocker);
    expect(hitl.length).toBeGreaterThan(0);
    expect(rowIds()).toEqual(sortByAbsoluteUrgency(hitl).map((task) => task.id));
  });

  it("reduces the rows to one status", () => {
    renderList("status=done");

    expect(rowIds()).toEqual(
      taskFixtures.filter((task) => task.status === "done").map((t) => t.id),
    );
  });

  it("reduces the rows with the free-text search", () => {
    renderList("status=all&q=orçamento");

    expect(rowIds()).toHaveLength(1);
    expect(screen.getByText("Aprovar orçamento do trimestre")).toBeInTheDocument();
  });

  it("filters by project and by assignee", () => {
    const project = projectId(1);
    const snapshot = makeSnapshot({
      projects: [makeProject({ id: project, name: "Example Studio" })],
      tasks: [
        makeTask({ id: taskId(1), project_id: project, title: "Com projeto", assignee_id: AI }),
        makeTask({ id: taskId(2), project_id: null, title: "Sem projeto", assignee_id: HUMAN }),
      ],
    });

    const { unmount } = renderList(`project_f=${project}`, snapshot);
    expect(rowIds()).toEqual([taskId(1)]);
    unmount();

    const inbox = renderList("project_f=inbox", snapshot);
    expect(rowIds()).toEqual([taskId(2)]);
    inbox.unmount();

    renderList(`assignee=${HUMAN}`, snapshot);
    expect(rowIds()).toEqual([taskId(2)]);
  });

  it("writes a filter change back to the URL", async () => {
    const user = userEvent.setup();
    renderList("view=list");

    await user.click(screen.getByRole("button", { name: "HITL" }));

    expect(replace).toHaveBeenCalledWith("/?view=list&hitl=1", { scroll: false });
  });

  it("'Só agentes' writes by=agents to the URL; the rows show who created them", async () => {
    const user = userEvent.setup();
    renderList("view=list");

    expect(screen.getByTestId("master-list-creator-all")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByTestId("task-creator").length).toBeGreaterThan(0);
    await user.click(screen.getByTestId("master-list-creator-agents"));
    expect(replace).toHaveBeenCalledWith("/?view=list&by=agents", { scroll: false });
  });

  it("debounces the free-text query so typing does not rewrite the URL per keystroke", () => {
    vi.useFakeTimers();
    try {
      renderList("view=list");

      const input = screen.getByLabelText("Pesquisar tarefas");
      fireEvent.change(input, { target: { value: "orç" } });
      fireEvent.change(input, { target: { value: "orçam" } });
      expect(replace).not.toHaveBeenCalled();

      vi.advanceTimersByTime(120);
      expect(replace).toHaveBeenCalledWith("/?view=list&q=or%C3%A7am", { scroll: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps every key typed faster than the URL write (60 ms per key)", async () => {
    // Real timers on purpose: 60 ms between keys against the real 120 ms debounce. The URL never
    // catches up during the test (`useSearchParams` is a constant here), the worst case: the
    // field used to be bound to it and put the old value back after every key.
    const user = userEvent.setup({ delay: 60 });
    renderList("view=list");

    const input = screen.getByLabelText("Pesquisar tarefas");
    await user.type(input, "servidor");

    expect(input).toHaveValue("servidor");
    await waitFor(() =>
      expect(replace).toHaveBeenLastCalledWith("/?view=list&q=servidor", { scroll: false }),
    );
  });

  it("a late URL update never types over the focused field", async () => {
    const user = userEvent.setup();
    const view = renderList("view=list");

    const input = screen.getByLabelText("Pesquisar tarefas");
    await user.type(input, "servidor");
    // An older write lands while the owner is still in the box.
    currentParams = new URLSearchParams("view=list&q=serv");
    view.rerender(<MasterList snapshot={FIXTURE_SNAPSHOT} agents={AGENTS} />);
    expect(input).toHaveValue("servidor");
  });

  it("takes a URL change into the field when nobody is typing (back/forward)", () => {
    const view = renderList("view=list&q=dns");
    const input = screen.getByLabelText("Pesquisar tarefas");
    expect(input).toHaveValue("dns");

    currentParams = new URLSearchParams("view=list&q=backup");
    view.rerender(<MasterList snapshot={FIXTURE_SNAPSHOT} agents={AGENTS} />);
    expect(input).toHaveValue("backup");
  });

  // The caret still in the box, the typed text already in the URL: a Back
  // must bring the older query into the field, not leave the field and the list disagreeing.
  it("takes a Back into the field even while it has focus, once nothing is waiting", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const view = renderList("view=list&q=dns");
      const input = screen.getByLabelText("Pesquisar tarefas");
      await user.clear(input);
      await user.type(input, "backup");
      await vi.advanceTimersByTimeAsync(500);
      expect(input).toHaveFocus();
      // The URL caught up with the typing…
      currentParams = new URLSearchParams("view=list&q=backup");
      view.rerender(<MasterList snapshot={FIXTURE_SNAPSHOT} agents={AGENTS} />);
      expect(input).toHaveValue("backup");

      // …then Back, with the caret still in the box.
      currentParams = new URLSearchParams("view=list&q=dns");
      view.rerender(<MasterList snapshot={FIXTURE_SNAPSHOT} agents={AGENTS} />);
      expect(input).toHaveValue("dns");
    } finally {
      vi.useRealTimers();
    }
  });

  it("'Limpar filtros' empties the field even before the typed text reached the URL", async () => {
    const user = userEvent.setup();
    renderList("view=list&hitl=1");

    const input = screen.getByLabelText("Pesquisar tarefas");
    await user.type(input, "abc");
    expect(input).toHaveValue("abc");
    // Usually within the debounce, so the URL has no `q` yet and does not change for the field.
    await user.click(screen.getAllByRole("button", { name: "Limpar filtros" })[0]!);

    expect(input).toHaveValue("");
    // No keystroke still waiting writes "abc" back after the reset.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(replace).toHaveBeenLastCalledWith("/?view=list", { scroll: false });
  });

  it("a done or cancelled row never says 'atrasada'; open work still does", () => {
    const past = new Date(Date.now() - 20 * 86_400_000).toISOString();
    const snapshot = makeSnapshot({
      tasks: [
        makeTask({ id: taskId(1), title: "DNS cutover", status: "done", deadline_at: past }),
        makeTask({ id: taskId(2), title: "Old idea", status: "cancelled", deadline_at: past }),
        makeTask({ id: taskId(3), title: "Still open", status: "todo", deadline_at: past }),
      ],
    });
    renderList("status=all", snapshot);

    const deadlineOf = (title: string) =>
      screen.getByRole("row", { name: `Tarefa: ${title}` }).querySelector('[data-col="deadline"]')
        ?.textContent ?? "";
    expect(deadlineOf("DNS cutover")).not.toMatch(/atrasada/);
    expect(deadlineOf("Old idea")).not.toMatch(/atrasada/);
    expect(deadlineOf("Still open")).toMatch(/atrasada 20 d/);
  });

  it("shows an empty state when nothing matches", () => {
    renderList("q=zzzzz");

    expect(screen.queryAllByTestId("master-list-row")).toHaveLength(0);
    expect(screen.getByText("Nenhuma tarefa corresponde aos filtros")).toBeInTheDocument();
  });
});

describe("MasterList — display order", () => {
  it("renders the rows in the ?sort= mode's order", () => {
    renderList("status=all&sort=title");

    expect(rowIds()).toEqual(sortTasks(taskFixtures, "title").map((task) => task.id));
  });

  it("treats a garbage ?sort= as the contract default", () => {
    renderList("status=all&sort=nonsense");

    expect(rowIds()).toEqual(sortByAbsoluteUrgency(taskFixtures).map((task) => task.id));
  });

  it("opens the toolbar select on the URL's mode, urgency by default", () => {
    const first = renderList("");
    expect(screen.getByTestId("master-list-sort")).toHaveValue("urgency");
    first.unmount();

    renderList("sort=deadline");
    expect(screen.getByTestId("master-list-sort")).toHaveValue("deadline");
  });

  it("writes ?sort= to the URL when the mode changes", async () => {
    const user = userEvent.setup();
    renderList("view=list");

    await user.selectOptions(screen.getByTestId("master-list-sort"), "created");

    expect(replace).toHaveBeenCalledWith("/?view=list&sort=created", { scroll: false });
  });

  it("offers every sort mode in pt-PT", () => {
    renderList("");

    const labels = Array.from(
      screen.getByTestId("master-list-sort").querySelectorAll("option"),
    ).map((option) => option.textContent);

    expect(labels).toEqual([
      "Urgência",
      "Nome (A–Z)",
      "Criação (recentes)",
      "Atualização (recentes)",
      "Prazo (mais próximo)",
    ]);
  });
});

describe("MasterList — row selection of a task", () => {
  const project = projectId(2);
  const snapshot = makeSnapshot({
    projects: [makeProject({ id: project, name: "Example Studio" })],
    tasks: [
      makeTask({ id: taskId(5), project_id: project, title: "Tarefa com projeto" }),
      makeTask({ id: taskId(6), project_id: null, title: "Tarefa do inbox" }),
    ],
  });

  it("sets ?project=&task= on click, which is what opens the slide-over", async () => {
    const user = userEvent.setup();
    renderList("view=list", snapshot);

    await user.click(screen.getByRole("row", { name: "Tarefa: Tarefa com projeto" }));

    expect(replace).toHaveBeenCalledWith(`/?view=list&project=${project}&task=${taskId(5)}`, {
      scroll: false,
    });
  });

  it("sets only ?task= for an unfiled inbox task", async () => {
    const user = userEvent.setup();
    renderList("view=list&project=other", snapshot);

    await user.click(screen.getByRole("row", { name: "Tarefa: Tarefa do inbox" }));

    expect(replace).toHaveBeenCalledWith(`/?view=list&task=${taskId(6)}`, { scroll: false });
  });

  it("moves with the arrow keys and opens with Enter", async () => {
    const user = userEvent.setup();
    renderList("view=list", snapshot);

    const rows = screen.getAllByTestId("master-list-row");
    const [first, second] = rows;
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    first?.focus();
    await user.keyboard("{ArrowDown}");
    expect(second).toHaveFocus();

    await user.keyboard("{ArrowUp}");
    expect(first).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(replace).toHaveBeenCalledTimes(1);
  });
});

describe("MasterList — multi-select", () => {
  it("counts the checked rows and reports them to the caller", async () => {
    const user = userEvent.setup();
    const onSelectionChange = vi.fn();
    renderList("status=all", FIXTURE_SNAPSHOT, { onSelectionChange });

    const first = taskFixtures[0];
    expect(first).toBeDefined();

    await user.click(screen.getByRole("checkbox", { name: `Selecionar ${first?.title}` }));

    expect(screen.getByTestId("master-list-selection")).toHaveTextContent("1 selecionada");
    expect(onSelectionChange).toHaveBeenLastCalledWith([first?.id]);
    // The checkbox must not also open the slide-over.
    expect(replace).not.toHaveBeenCalled();
  });

  it("selects and clears every visible row from the header checkbox", async () => {
    const user = userEvent.setup();
    const onSelectionChange = vi.fn();
    renderList("", FIXTURE_SNAPSHOT, { onSelectionChange });

    const selectAll = screen.getByRole("checkbox", {
      name: "Selecionar todas as tarefas visíveis",
    });
    const visible = rowIds().length;

    await user.click(selectAll);
    expect(onSelectionChange).toHaveBeenLastCalledWith(rowIds());
    expect(screen.getByTestId("master-list-selection")).toHaveTextContent(
      `${visible} selecionadas`,
    );

    await user.click(selectAll);
    expect(onSelectionChange).toHaveBeenLastCalledWith([]);
    expect(screen.queryByTestId("master-list-selection")).not.toBeInTheDocument();
  });

  // The bar used to be the toolbar's last line: checking the first row pushed every
  // row down 44 px. It is now the list's last band (under the scroll area, so appearing only
  // shortens the scroll area from the bottom) and is last in the DOM, so the
  // keyboard meets the rows before the bulk actions, as the eye does.
  it("shows the selection bar below the rows, outside the toolbar, without moving them", async () => {
    const user = userEvent.setup();
    renderList("status=all", FIXTURE_SNAPSHOT);
    const first = taskFixtures[0];
    await user.click(screen.getByRole("checkbox", { name: `Selecionar ${first?.title}` }));

    const bar = screen.getByTestId("master-list-selection");
    const list = screen.getByTestId("master-list");
    const toolbar = screen.getByTestId("master-list-toolbar");
    const rows = screen.getByRole("table", { name: "Lista mestra de tarefas" });

    expect(toolbar).not.toContainElement(bar);
    expect(bar.parentElement).toBe(list);
    // Last in the list's column, and it never squeezes: the scroll area gives up the height.
    expect(list.lastElementChild).toBe(bar);
    expect(bar).toHaveClass("shrink-0");
    expect(bar).not.toHaveClass("order-last");
    expect(rows.closest(".master-list__scroll")).toHaveClass("flex-1");
  });

  it("Tab reaches the rows before the bulk actions, in the order they are drawn", async () => {
    const user = userEvent.setup();
    renderList("status=all", FIXTURE_SNAPSHOT);
    const first = taskFixtures[0];
    const box = screen.getByRole("checkbox", { name: `Selecionar ${first?.title}` });
    await user.click(box);
    const bar = screen.getByTestId("master-list-selection");
    const clear = within(bar).getByRole("button", { name: "Limpar seleção" });
    const rows = screen.getByRole("table", { name: "Lista mestra de tarefas" });

    // DOM order: the toolbar, the rows, then the bar.
    expect(rows.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // From the box just ticked, the next stop is still in the rows, not in the bar.
    expect(box).toHaveFocus();
    await user.tab();
    expect(rows).toContainElement(document.activeElement as HTMLElement);
    // Shift+Tab from the bar's last control walks back through the bar into the rows.
    clear.focus();
    const stops: Element[] = [];
    for (let step = 0; step < 20 && !rows.contains(document.activeElement); step += 1) {
      await user.tab({ shift: true });
      stops.push(document.activeElement!);
    }
    expect(rows).toContainElement(document.activeElement as HTMLElement);
    expect(stops.slice(0, -1).every((stop) => bar.contains(stop))).toBe(true);
  });
});

describe("MasterList — columns", () => {
  it("joins the project name and the assignee name onto the row", () => {
    const project = projectId(3);
    const snapshot = makeSnapshot({
      projects: [makeProject({ id: project, name: "Example Studio" })],
      tasks: [
        makeTask({
          id: taskId(7),
          project_id: project,
          title: "Tarefa ligada",
          assignee_id: AI,
          assignee_type: "ai",
          is_ai_blocker: true,
        }),
      ],
    });

    renderList("", snapshot);

    const row = screen.getByRole("row", { name: "Tarefa: Tarefa ligada" });
    expect(row).toHaveTextContent("Example Studio");
    // The assignee is plain text ("para dev" in a card, "dev" under the
    // Responsável head), no longer an "AI · dev" pill; its kind moves to the tooltip.
    const assignee = row.querySelector('[data-col="assignee"]');
    expect(assignee).toHaveTextContent("dev");
    expect(assignee?.querySelector("[title]")).toHaveAttribute("title", "Agente: dev");
    expect(row).toHaveTextContent("HITL");
    expect(row).toHaveTextContent("A fazer");
  });

  it("the status is the row's only pill; creator and assignee are plain text", () => {
    renderList("");

    const row = screen.getAllByTestId("master-list-row")[0] as HTMLElement;
    const pill = row.querySelector('[data-col="status"] [data-status]');
    expect(pill).not.toBeNull();
    expect(pill).toHaveClass("rounded-full");
    for (const col of ["creator", "assignee", "project"]) {
      expect(row.querySelector(`[data-col="${col}"] .rounded-full`)).toBeNull();
    }
    expect(row.querySelector('[data-testid="task-creator"]')).toHaveAttribute("data-creator");
  });

  it("an unassigned task shows the table's muted dash, named for screen readers", () => {
    const task = makeTask({ id: taskId(9), title: "Sem dono", assignee_id: null });
    renderList("", makeSnapshot({ tasks: [{ ...task, assignee_type: "unassigned" }] }));

    const cell = screen
      .getByRole("row", { name: "Tarefa: Sem dono" })
      .querySelector('[data-col="assignee"]');
    expect(cell).toHaveTextContent("Sem atribuição");
    expect(cell?.querySelector(".master-list__none")).not.toBeNull();
  });

  it("the header cells carry their column id, so the width tiers can size them", () => {
    renderList("");

    const heads = screen.getAllByRole("columnheader").map((head) => head.getAttribute("data-col"));
    expect(heads).toEqual([
      "select",
      "urgency",
      "title",
      "project",
      "creator",
      "assignee",
      "status",
      "deadline",
      "updated",
      "complete",
    ]);
  });

  it("leads the row with the square selection box and trails it with the round complete one", () => {
    renderList("");

    const cols = Array.from(
      screen.getAllByTestId("master-list-row")[0]?.querySelectorAll("[data-col]") ?? [],
    ).map((cell) => cell.getAttribute("data-col"));

    expect(cols).toEqual([
      "select",
      "urgency",
      "title",
      "project",
      "creator",
      "assignee",
      "status",
      "deadline",
      "updated",
      "complete",
    ]);
  });

  it("the leading checkbox selects, the trailing circle completes", async () => {
    const user = userEvent.setup();
    const task = makeTask({
      id: taskId(8),
      project_id: projectId(3),
      title: "Tarefa com as duas caixas",
      status: "todo",
    });
    renderList("", makeSnapshot({ tasks: [task] }));

    const row = screen.getByRole("row", { name: `Tarefa: ${task.title}` });
    const cells = row.querySelectorAll("[data-col]");
    const first = cells[0];
    const last = cells[cells.length - 1];

    // Square select leads, and counts into the bulk bar (never opens the task).
    const select = screen.getByRole("checkbox", { name: `Selecionar ${task.title}` });
    expect(first?.contains(select)).toBe(true);
    await user.click(select);
    expect(screen.getByTestId("master-list-selection")).toHaveTextContent("1 selecionada");
    expect(setTaskStatus).not.toHaveBeenCalled();

    // Round completion trails, and writes the status.
    const complete = screen.getByTestId("master-list-complete");
    expect(last?.contains(complete)).toBe(true);
    expect(complete).toHaveClass("torrelume-complete-toggle");
    await user.click(complete);
    await waitFor(() => expect(setTaskStatus).toHaveBeenCalledWith(task.id, "done"));
  });

  it("the row boxes keep a 24 px box with a 32 px / 44 px hit area around it", async () => {
    const user = userEvent.setup();
    const task = makeTask({
      id: taskId(8),
      project_id: projectId(3),
      title: "Caixas",
      status: "todo",
    });
    renderList("", makeSnapshot({ tasks: [task] }));

    const selectLabel = screen
      .getByRole("checkbox", { name: "Selecionar Caixas" })
      .closest("label");
    const completeLabel = screen.getByTestId("master-list-complete").closest("label");
    for (const label of [selectLabel, completeLabel]) {
      expect(label).toHaveClass("size-6", "touch-hit", "row-box-hit");
    }
    // The hit area is the label: a click on it selects and never opens the slide-over.
    await user.click(selectLabel!);
    expect(screen.getByTestId("master-list-selection")).toHaveTextContent("1 selecionada");
    expect(replace).not.toHaveBeenCalled();
  });

  it("ticks a task complete from the row", async () => {
    const user = userEvent.setup();
    const task = makeTask({
      id: taskId(8),
      project_id: projectId(3),
      title: "Tarefa a fechar",
      status: "todo",
    });
    renderList("", makeSnapshot({ tasks: [task] }));

    await user.click(screen.getByTestId("master-list-complete"));

    await waitFor(() => expect(setTaskStatus).toHaveBeenCalledWith(task.id, "done"));
  });
});

/* -------------------------------------------------------------------------- */
/* The archive                                                        */
/* -------------------------------------------------------------------------- */

describe("MasterList — archive", () => {
  const ARCHIVED = makeTask({
    id: taskId(20),
    title: "Entrega ao cliente",
    status: "done",
    archived_at: "2026-09-01T10:00:00.000Z",
  });

  beforeEach(() => {
    listArchivedTasks.mockResolvedValue({ ok: true, tasks: [ARCHIVED] });
    unarchiveTask.mockResolvedValue({ ok: true });
    purgeArchiveNow.mockResolvedValue({ ok: true, purged: 2, failed: 0 });
  });

  it("does not fetch the archive while the toggle is off", () => {
    renderList("");
    expect(listArchivedTasks).not.toHaveBeenCalled();
  });

  it("fetches archived tasks when ?archived=1 and renders them with the badge", async () => {
    renderList("archived=1", makeSnapshot({ tasks: taskFixtures }));

    expect(listArchivedTasks).toHaveBeenCalledWith({ projectId: null });
    await waitFor(() => expect(rowIds()).toEqual([ARCHIVED.id]));
    expect(screen.getByTestId("archive-badge")).toBeInTheDocument();
  });

  it("passes the project filter to the server read", async () => {
    renderList(`archived=1&project_f=${projectId(1)}`);
    await waitFor(() =>
      expect(listArchivedTasks).toHaveBeenCalledWith({ projectId: projectId(1) }),
    );
  });

  it("does not offer an archived row for selection", async () => {
    renderList("archived=1");
    await waitFor(() => expect(rowIds()).toEqual([ARCHIVED.id]));

    expect(
      screen.queryByRole("checkbox", { name: `Selecionar ${ARCHIVED.title}` }),
    ).not.toBeInTheDocument();
  });

  it("does not offer an archived row the complete toggle (ADR-0008)", async () => {
    renderList("archived=1");
    await waitFor(() => expect(rowIds()).toEqual([ARCHIVED.id]));

    expect(screen.queryByTestId("master-list-complete")).not.toBeInTheDocument();
  });

  it("restores a row and warns that the files may already be gone", async () => {
    const user = userEvent.setup();
    renderList("archived=1");
    await waitFor(() => expect(rowIds()).toEqual([ARCHIVED.id]));

    await user.click(screen.getByTestId("master-list-restore"));

    expect(unarchiveTask).toHaveBeenCalledWith(ARCHIVED.id);
    await waitFor(() =>
      expect(screen.getByTestId("master-list-notice")).toHaveTextContent(
        "Os ficheiros anexados podem já ter sido removidos.",
      ),
    );
    expect(screen.queryAllByTestId("master-list-row")).toHaveLength(0);
  });

  it("reports a failed read instead of pretending the archive is empty", async () => {
    listArchivedTasks.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "boom" },
    });

    renderList("archived=1");

    await waitFor(() =>
      expect(screen.getByText("Não foi possível ler o arquivo")).toBeInTheDocument(),
    );
  });

  it("toggling the chip writes ?archived=1 without pinning a status list", async () => {
    const user = userEvent.setup();
    renderList("");

    await user.click(screen.getByTestId("master-list-archive-toggle"));

    expect(replace).toHaveBeenCalledWith("/?archived=1", { scroll: false });
  });

  it("offers 'Purgar agora' only inside the archive, and reports what it removed", async () => {
    const user = userEvent.setup();
    renderList("");
    expect(screen.queryByTestId("master-list-purge-now")).not.toBeInTheDocument();

    renderList("archived=1");
    await user.click(screen.getAllByTestId("master-list-purge-now")[0] as HTMLElement);

    expect(purgeArchiveNow).toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId("master-list-notice")).toHaveTextContent(
        "Purga concluída: 2 ficheiro(s) removido(s).",
      ),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Filters on the phone, the four states                       */
/* -------------------------------------------------------------------------- */

describe("MasterList — 'Limpar filtros'", () => {
  it("clears every filter at once, not only the search text", async () => {
    const user = userEvent.setup();
    renderList("view=list&hitl=1&by=agents&q=zzzzz");

    // The empty state offers the same reset as the toolbar.
    const clear = screen.getAllByRole("button", { name: "Limpar filtros" });
    await user.click(clear[0] as HTMLElement);

    expect(replace).toHaveBeenLastCalledWith("/?view=list", { scroll: false });
  });
});

describe("MasterList — the filter sheet", () => {
  it("names the number of filters that are on", () => {
    renderList("hitl=1&by=mine");

    expect(screen.getByTestId("master-list-filters-button")).toHaveAccessibleName("Filtros (2)");
  });

  it("shows no count while every filter is at its default", () => {
    renderList("");

    expect(screen.getByTestId("master-list-filters-button")).toHaveAccessibleName("Filtros");
  });

  it("edits a draft: nothing reaches the URL until 'Aplicar'", async () => {
    const user = userEvent.setup();
    renderList("view=list");

    await user.click(screen.getByTestId("master-list-filters-button"));
    const sheet = screen.getByRole("dialog", { name: "Filtros" });
    expect(sheet).toHaveFocus();

    // Every select in the sheet has a visible label.
    expect(within(sheet).getByLabelText("Projeto")).toBeInstanceOf(HTMLSelectElement);
    expect(within(sheet).getByLabelText("Responsável")).toBeInstanceOf(HTMLSelectElement);
    expect(within(sheet).getByLabelText("Ordenar por")).toBeInstanceOf(HTMLSelectElement);

    await user.click(within(sheet).getByRole("button", { name: "HITL" }));
    await user.click(within(sheet).getByRole("button", { name: "Só agentes" }));
    expect(replace).not.toHaveBeenCalled();

    await user.click(within(sheet).getByRole("button", { name: "Aplicar" }));
    expect(replace).toHaveBeenCalledWith("/?view=list&hitl=1&by=agents", { scroll: false });
    expect(screen.queryByRole("dialog", { name: "Filtros" })).not.toBeInTheDocument();
    expect(screen.getByTestId("master-list-filters-button")).toHaveFocus();
  });

  it("'Limpar' resets the draft and closing drops it", async () => {
    const user = userEvent.setup();
    renderList("view=list&hitl=1");

    await user.click(screen.getByTestId("master-list-filters-button"));
    let sheet = screen.getByRole("dialog", { name: "Filtros" });
    expect(within(sheet).getByRole("button", { name: "HITL" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(within(sheet).getByRole("button", { name: "Limpar" }));
    expect(within(sheet).getByRole("button", { name: "HITL" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Filtros" })).not.toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();

    // Reopened, it starts again from the URL, not from the dropped draft.
    await user.click(screen.getByTestId("master-list-filters-button"));
    sheet = screen.getByRole("dialog", { name: "Filtros" });
    expect(within(sheet).getByRole("button", { name: "HITL" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});

describe("MasterList — 'Mais filtros' between 60 and 80rem", () => {
  it("counts only the filters it folds away, and opens the same sheet", async () => {
    const user = userEvent.setup();
    // `q` and `project_f` stay inline; HITL and the creator fold behind the button.
    renderList("view=list&hitl=1&by=mine&project_f=inbox");

    const more = screen.getByTestId("master-list-more-filters");
    // jsdom has no container queries, so the button keeps its default `display: none` here;
    // its text is what the 60–80rem toolbar shows.
    expect(more).toHaveTextContent("Mais filtros (2)");
    expect(more).toHaveClass("master-list__more");
    // What the container query does at 60–80rem, so the button can take focus back.
    more.style.display = "inline-flex";

    await user.click(more);
    const sheet = screen.getByRole("dialog", { name: "Filtros" });
    expect(within(sheet).getByRole("button", { name: "Só meus" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.keyboard("{Escape}");
    expect(more).toHaveFocus();
  });

  it("marks the secondary groups as the ones that fold", () => {
    renderList("view=list");

    const toolbar = screen.getByTestId("master-list-toolbar");
    expect(screen.getByTestId("master-list-creator").closest(".master-list__fold")).not.toBeNull();
    expect(
      within(toolbar).getByTestId("master-list-archive-toggle").closest(".master-list__fold"),
    ).not.toBeNull();
    // The status chips and the main selects never fold.
    expect(within(toolbar).getByLabelText("Projeto").closest(".master-list__fold")).toBeNull();
    expect(
      within(toolbar).getByRole("group", { name: "Estado" }).closest(".master-list__fold"),
    ).toBeNull();
  });
});

describe("MasterList — states (ADR-0022 rule 10)", () => {
  beforeEach(() => {
    listArchivedTasks.mockResolvedValue({ ok: true, tasks: [] });
  });

  it("an empty list says how the first task gets here, with the way there", async () => {
    const user = userEvent.setup();
    renderList("view=list", makeSnapshot({ tasks: [] }));

    const empty = screen.getByTestId("master-list-empty");
    expect(empty).toHaveTextContent("Ainda não há tarefas");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    await user.click(within(empty).getByRole("button", { name: "Ir para o canvas" }));
    expect(replace).toHaveBeenCalledWith("/?view=canvas", { scroll: false });
  });

  it("draws the shape of the rows while the archive loads", () => {
    listArchivedTasks.mockReturnValue(new Promise(() => {}));
    renderList("archived=1");

    const loading = screen.getByText("A carregar o arquivo…").closest("[data-state]");
    expect(loading).toHaveAttribute("data-state", "loading");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("retries a failed archive read", async () => {
    const user = userEvent.setup();
    listArchivedTasks.mockResolvedValueOnce({
      ok: false,
      error: { code: "internal_error", message: "boom" },
    });
    listArchivedTasks.mockResolvedValueOnce({ ok: true, tasks: [] });

    renderList("archived=1");
    const error = await screen.findByTestId("master-list-error");
    expect(error).toHaveAttribute("role", "alert");

    await user.click(within(error).getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(listArchivedTasks).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("O arquivo está vazio")).toBeInTheDocument();
  });
});
