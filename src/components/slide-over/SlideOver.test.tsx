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

const createTasks = vi.fn(async () => ({ ok: true as const, ids: ["a", "b"] }));
const createSubtask = vi.fn(async () => ({ ok: true as const, id: "new-subtask" }));
const updateTask = vi.fn(async () => ({ ok: true as const }));
const setTaskStatus = vi.fn(async () => ({ ok: true as const }));
const deleteTask = vi.fn(async () => ({ ok: true as const }));
const updateProjectNotes = vi.fn(async () => ({ ok: true as const }));
// The tray's bulk bar reaches these through `BulkActions`.
const bulkUpdateTasks = vi.fn(async () => ({ ok: true as const }));
const bulkDeleteTasks = vi.fn(async () => ({ ok: true as const, ids: [] as string[] }));
const bulkRestoreTasks = vi.fn(async () => ({ ok: true as const }));

vi.mock("@/actions/tasks", () => ({
  createTasks,
  createSubtask,
  updateTask,
  setTaskStatus,
  deleteTask,
  updateProjectNotes,
  bulkUpdateTasks,
  bulkDeleteTasks,
  bulkRestoreTasks,
}));

// The notes log sits inside the panel. Like the three sections above it loads its own
// rows through a Server Action and opens a Realtime channel, so both are stubbed: this file tests
// the panel, `src/components/notes/NotesPanel.test.tsx` tests the notes.
const listNotes = vi.fn(async () => ({ ok: true as const, notes: [] }));

vi.mock("@/actions/notes", () => ({
  listNotes,
  createNote: vi.fn(async () => ({ ok: true, id: "note" })),
  updateNote: vi.fn(async () => ({ ok: true })),
  deleteNote: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/lib/notes/live", () => ({ subscribeProjectNotes: () => () => {} }));

// Three self-loading client components sit inside the panel (the cover control,
// the project links list and the task attachments panel). None of them is under test here, and
// all three import Server Actions that reach for Supabase, so each module is stubbed with the
// empty-but-successful envelope its component expects on mount.
vi.mock("@/actions/covers", () => ({
  createCoverUploadUrls: vi.fn(async () => ({ ok: false, error: { message: "stub" } })),
  commitProjectCover: vi.fn(async () => ({ ok: true })),
  removeProjectCover: vi.fn(async () => ({ ok: true })),
}));

// Pessoas and Conversas load their own rows; empty here.
vi.mock("@/actions/crm", () => ({
  listProjectPeople: vi.fn(async () => ({ ok: true, people: [] })),
  listProjectConversations: vi.fn(async () => ({ ok: true, conversations: [], events: [] })),
  searchContacts: vi.fn(async () => ({ ok: true, contacts: [] })),
  addNewContactToProject: vi.fn(async () => ({ ok: true, id: "c" })),
  linkContact: vi.fn(async () => ({ ok: true })),
  unlinkContact: vi.fn(async () => ({ ok: true })),
  updateContact: vi.fn(async () => ({ ok: true })),
  updateProjectContact: vi.fn(async () => ({ ok: true })),
  logInteraction: vi.fn(async () => ({ ok: true, id: "i", taskId: null })),
  updateInteraction: vi.fn(async () => ({ ok: true })),
  deleteInteraction: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/actions/links", () => ({
  listProjectLinks: vi.fn(async () => ({ ok: true, links: [] })),
  addProjectLink: vi.fn(async () => ({ ok: true, id: "link" })),
  updateProjectLink: vi.fn(async () => ({ ok: true })),
  deleteProjectLink: vi.fn(async () => ({ ok: true })),
  reorderProjectLinks: vi.fn(async () => ({ ok: true })),
  refreshGithubMeta: vi.fn(async () => ({ ok: true, meta: {}, refreshed: false })),
}));

// The project repos panel also self-loads through a Server Action.
vi.mock("@/actions/project-repos", () => ({
  listProjectRepos: vi.fn(async () => ({ ok: true, repos: [] })),
  addProjectRepo: vi.fn(async () => ({ ok: true, id: "repo" })),
  deleteProjectRepo: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/actions/attachments", () => ({
  listTaskAttachments: vi.fn(async () => ({ ok: true, attachments: [] })),
  signedAttachmentUrl: vi.fn(async () => ({ ok: true, url: null, thumbUrl: null })),
  createAttachmentUploadUrl: vi.fn(async () => ({ ok: false, error: { message: "stub" } })),
  commitAttachment: vi.fn(async () => ({ ok: true })),
  addUrlAttachment: vi.fn(async () => ({ ok: true, id: "att" })),
  deleteAttachment: vi.fn(async () => ({ ok: true })),
}));

// The project's money loads itself too: nothing written down here.
vi.mock("@/actions/money", () => ({
  getProjectMoney: vi.fn(async () => ({
    ok: true,
    summary: null,
    lines: [],
    notes: 0,
    reports: 0,
  })),
  saveProjectMoney: vi.fn(async () => ({ ok: true })),
  saveMoneyLine: vi.fn(async () => ({ ok: true })),
  deleteMoneyLine: vi.fn(async () => ({ ok: true })),
}));

// The phase card and the reports tab load through their own Server Actions.
const setProjectPhase = vi.fn(async () => ({
  ok: true as const,
  state: {
    phase: "build" as const,
    phase_note: "a construir",
    phase_updated_at: "2026-11-10T19:00:00.000Z",
    phase_updated_by: "owner",
  },
}));
vi.mock("@/actions/project-phase", () => ({
  setProjectPhase,
  listPhaseHistory: vi.fn(async () => ({ ok: true, history: [] })),
}));
const REPORT_ID = "cccccccc-0000-4000-8000-000000000001";
const listProjectReports = vi.fn(async () => ({
  ok: true as const,
  truncated: false,
  reports: [
    {
      id: REPORT_ID,
      series_id: "cccccccc-0000-4000-8000-0000000000aa",
      version: 1,
      project_id: "11111111-0000-4000-8000-000000000001",
      task_id: "22222222-0000-4000-8000-000000000001",
      title: "Revisão da Sentinela",
      superseded_by: null,
      author_kind: "agent" as const,
      author_agent_id: "aaaaaaaa-0000-4000-8000-000000000001",
      author_mandate_id: null,
      created_at: "2026-11-10T18:00:00.000Z",
    },
  ],
}));
vi.mock("@/actions/reports", () => ({
  listProjectReports,
  getReport: vi.fn(async () => ({ ok: false, error: { code: "not_found", message: "stub" } })),
}));

// The share dialog is opened from the panel in one test; it lists no links here.
vi.mock("@/actions/share", () => ({
  listShareLinks: vi.fn(async () => ({ ok: true, links: [] })),
  createShareLink: vi.fn(),
  revokeShareLink: vi.fn(),
}));

const { SlideOver } = await import("./SlideOver");
const { computeAllStats } = await import("@/lib/data/stats");
const { makeProject, makeTask, projectId, taskId } = await import("@/lib/data/fixtures");
type GraphSnapshot = import("@/lib/data/types").GraphSnapshot;
type AgentOption = import("./types").AgentOption;

const PROJECT = projectId(1);
/** A second project with no tasks, for the empty-list button. */
const EMPTY_PROJECT = projectId(2);
const CALM = taskId(1);
const HITL = taskId(2);
const SUB = taskId(3);

const AGENTS: readonly AgentOption[] = [
  { id: "aaaaaaaa-0000-4000-8000-000000000001", name: "dev", slug: "dev", kind: "ai" },
  { id: "aaaaaaaa-0000-4000-8000-000000000002", name: "Alex", slug: "owner", kind: "human" },
];

function snapshot(): GraphSnapshot {
  const projects = [
    makeProject({
      id: PROJECT,
      name: "Example Studio",
      summary: "operação central",
      context_md: "# Contexto\n\nO que é.",
      goals_md: "- Meta um",
    }),
    makeProject({ id: EMPTY_PROJECT, name: "Projeto vazio" }),
  ];
  const tasks = [
    makeTask({ id: CALM, project_id: PROJECT, title: "Tarefa calma", priority: "low" }),
    makeTask({
      id: HITL,
      project_id: PROJECT,
      title: "Aprovar orçamento",
      priority: "low",
      is_ai_blocker: true,
      status: "blocked",
    }),
    makeTask({
      id: SUB,
      project_id: PROJECT,
      parent_task_id: HITL,
      title: "Passo da subtarefa",
    }),
    makeTask({ id: taskId(9), project_id: null, title: "Tarefa do inbox" }),
  ];

  // `GraphSnapshot` also carries `tags`/`projectTags`, `coverUrls`, the three board fields and
  // `regions`; this panel reads none of them.
  return {
    projects,
    edges: [],
    tasks,
    stats: computeAllStats(projects, tasks),
    tags: [],
    projectTags: [],
    coverUrls: {},
    boards: [],
    boardProjects: [],
    boardImageUrls: {},
    regions: [],
  };
}

function renderSlideOver(search: string) {
  currentParams = new URLSearchParams(search);
  return render(<SlideOver snapshot={snapshot()} agents={AGENTS} />);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("SlideOver — open and close", () => {
  it("renders nothing without a ?project param", () => {
    renderSlideOver("");

    expect(screen.queryByTestId("slide-over")).not.toBeInTheDocument();
  });

  it("opens as an aria-modal dialog when ?project is set", () => {
    renderSlideOver(`project=${PROJECT}`);

    const panel = screen.getByTestId("slide-over");
    expect(panel).toHaveAttribute("aria-modal", "true");
    expect(panel).toHaveAttribute("role", "dialog");
    expect(screen.getByRole("heading", { name: "Example Studio" })).toBeInTheDocument();
  });

  // Two sections shared the project's id as their key, so switching project could drop one.
  it("gives every section of the panel a key of its own", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    renderSlideOver(`project=${PROJECT}`);
    const warnings = error.mock.calls.map((call) => String(call[0]));
    error.mockRestore();
    expect(warnings.filter((text) => text.includes("same key"))).toEqual([]);
  });

  it("scopes every markdown block in the panel to the kit's type", () => {
    renderSlideOver(`project=${PROJECT}`);

    expect(screen.getByTestId("slide-over")).toHaveClass("torrelume-md");
  });

  it("offers a Resumo / Trabalho switch for phones and keeps both columns mounted", async () => {
    renderSlideOver(`project=${PROJECT}`);

    const switcher = screen.getByTestId("slide-over-pages");
    expect(within(switcher).getByRole("button", { name: "Resumo", hidden: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("slide-over-left")).toBeInTheDocument();
    expect(screen.getByTestId("slide-over-right")).toBeInTheDocument();

    await userEvent
      .setup()
      .click(within(switcher).getByRole("button", { name: "Trabalho", hidden: true }));
    expect(
      within(switcher).getByRole("button", { name: "Trabalho", hidden: true }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("slide-over").querySelector("[data-mobile-page]")).toHaveAttribute(
      "data-mobile-page",
      "work",
    );
  });

  it("opens on the work page when a task is selected", () => {
    renderSlideOver(`project=${PROJECT}&task=${CALM}`);

    expect(screen.getByTestId("slide-over").querySelector("[data-mobile-page]")).toHaveAttribute(
      "data-mobile-page",
      "work",
    );
  });

  // The counts moved from a labelled grid above the cover to one line beside the
  // "Tarefas" heading, and only the non-zero ones are drawn (ADR-0022 D11).
  it("shows the project_stats counts beside the task list, non-zero only", () => {
    renderSlideOver(`project=${PROJECT}`);

    const counts = within(screen.getByTestId("slide-over-right")).getByTestId("slide-over-counts");
    expect(counts.querySelector('[data-count="pending"]')).toHaveTextContent("3 pendentes");
    expect(counts.querySelector('[data-count="hitl"]')).toHaveTextContent("1 HITL");
    expect(counts.querySelector('[data-count="ai"]')).toBeNull();
  });

  it("closes on Esc by dropping both params", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}&task=${HITL}`);

    await user.keyboard("{Escape}");

    expect(replace).toHaveBeenCalledWith("/", { scroll: false });
  });

  it("closes from the close button", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}`);

    await user.click(screen.getByRole("button", { name: "Fechar painel" }));

    expect(replace).toHaveBeenCalledWith("/", { scroll: false });
  });

  /* ----------------------------- the modal shell ---------------------------- */

  it("closes when the backdrop is clicked", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}`);

    await user.click(screen.getByTestId("slide-over-backdrop"));

    expect(replace).toHaveBeenCalledWith("/", { scroll: false });
  });

  it("does not close when a gesture merely ends on the backdrop", async () => {
    renderSlideOver(`project=${PROJECT}`);

    // mousedown inside the panel, click delivered on the backdrop: a drag that overshot,
    // not a dismissal.
    const backdrop = screen.getByTestId("slide-over-backdrop");
    fireEvent.mouseDown(screen.getByRole("heading", { name: "Example Studio" }));
    fireEvent.click(backdrop);

    expect(replace).not.toHaveBeenCalled();
  });

  it("splits the dashboard into an identity column and a work column", () => {
    renderSlideOver(`project=${PROJECT}`);

    const left = screen.getByTestId("slide-over-left");
    const right = screen.getByTestId("slide-over-right");

    expect(within(left).getByTestId("project-notes-log")).toBeInTheDocument();
    expect(within(left).getByTestId("project-notes")).toBeInTheDocument();
    expect(within(right).getByTestId("task-list")).toBeInTheDocument();
    // No more "Tarefas | Relatórios" tabs; the right column is the work alone.
    expect(within(right).getByRole("heading", { name: "Tarefas" })).toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });

  it("leads the identity column with content and folds the node's appearance last", () => {
    renderSlideOver(`project=${PROJECT}`);

    const left = screen.getByTestId("slide-over-left");
    const notes = within(left).getByTestId("project-notes");
    const appearance = within(left).getByTestId("node-appearance");
    expect(appearance.tagName).toBe("DETAILS");
    expect(appearance).not.toHaveAttribute("open");
    expect(within(appearance).getByText("Aparência do nó")).toBeInTheDocument();
    // Contexto and Objetivos come before the cover and the node controls.
    expect(
      notes.compareDocumentPosition(appearance) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(left.lastElementChild).toBe(appearance);
  });

  it("shows the phase in the header and on the identity column", () => {
    renderSlideOver(`project=${PROJECT}`);

    const header = screen
      .getByTestId("slide-over")
      .querySelector<HTMLElement>(".slide-over__header");
    expect(within(header as HTMLElement).getByTestId("phase-chip")).toHaveTextContent("Ideia");
    expect(
      within(screen.getByTestId("slide-over-left")).getByTestId("phase-card"),
    ).toBeInTheDocument();
  });

  // The reports left the right-column tab for a section of the identity column,
  // listed without a click; the task list stays on screen beside them.
  it("the identity column lists the project's reports, and a report opens its task", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}`);

    const reports = within(screen.getByTestId("slide-over-left")).getByTestId("slide-over-reports");
    expect(listProjectReports).toHaveBeenCalledWith(PROJECT);
    expect(await within(reports).findByText("Revisão da Sentinela")).toBeInTheDocument();
    expect(screen.getByTestId("task-list")).toBeInTheDocument();

    await user.click(screen.getByText("Revisão da Sentinela"));
    await user.click(await screen.findByTestId("report-task-link"));
    expect(replace).toHaveBeenLastCalledWith(
      expect.stringContaining(`task=${CALM}`),
      expect.anything(),
    );
  });

  it("offers a way out of a stale deep link", () => {
    renderSlideOver("project=11111111-1111-4111-8111-999999999999");

    expect(screen.getByText("Projeto não encontrado.")).toBeInTheDocument();
  });
});

describe("SlideOver — task list", () => {
  it("lists only this project's root tasks, sorted by absolute urgency", () => {
    renderSlideOver(`project=${PROJECT}`);

    const rows = within(screen.getByTestId("task-list")).getAllByTestId("task-item");
    expect(rows).toHaveLength(2);
    // HITL first even though both tasks are `low` priority (docs/03 §4).
    expect(rows[0]).toHaveTextContent("Aprovar orçamento");
    expect(rows[1]).toHaveTextContent("Tarefa calma");
    expect(screen.queryByText("Tarefa do inbox")).not.toBeInTheDocument();
  });

  it("shows the HITL badge for an is_ai_blocker task", () => {
    renderSlideOver(`project=${PROJECT}`);

    expect(screen.getAllByText("HITL").length).toBeGreaterThan(0);
  });

  it("writes ?task=<id> when a row is clicked", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}`);

    await user.click(screen.getByRole("button", { name: "Tarefa: Tarefa calma — A fazer" }));

    expect(replace).toHaveBeenCalledWith(`/?project=${PROJECT}&task=${CALM}`, { scroll: false });
  });

  it("opens the task detail from a ?project&task deep link, with its subtasks", () => {
    renderSlideOver(`project=${PROJECT}&task=${HITL}`);

    const detail = screen.getByTestId("task-detail");
    expect(detail).toHaveAccessibleName("Detalhe: Aprovar orçamento");
    expect(within(detail).getByText("Passo da subtarefa")).toBeInTheDocument();
    expect(within(detail).getByText("Subtarefas (1)")).toBeInTheDocument();
  });

  it("a subtask deep link opens the subtask's detail under its parent", () => {
    renderSlideOver(`project=${PROJECT}&task=${SUB}`);

    const detail = screen.getByTestId("task-detail");
    expect(detail).toHaveAccessibleName("Detalhe: Passo da subtarefa");
    // The parent's own detail stays closed: the subtask's is the one on screen.
    expect(screen.queryByText("Subtarefas (0)")).toBeInTheDocument();
  });

  /* ----------------------------- bulk completion ---------------------------- */

  it("bulk-completes the checked rows into the closed section, optimistically", async () => {
    const user = userEvent.setup();
    // Held pending so the optimistic paint can be asserted mid-transition: once the action
    // resolves, `useOptimistic` reverts to the (unchanged) snapshot prop.
    let resolveBulk: (value: { ok: true }) => void = () => {};
    bulkUpdateTasks.mockImplementationOnce(
      () =>
        new Promise<{ ok: true }>((resolve) => {
          resolveBulk = resolve;
        }),
    );
    renderSlideOver(`project=${PROJECT}`);

    await user.click(screen.getByRole("checkbox", { name: "Selecionar Tarefa calma" }));
    await user.click(screen.getByRole("checkbox", { name: "Selecionar Aprovar orçamento" }));
    expect(screen.getByTestId("task-list-selection")).toHaveTextContent("2 selecionadas");

    await user.selectOptions(screen.getByLabelText("Alterar estado"), "done");

    await waitFor(() => expect(bulkUpdateTasks).toHaveBeenCalled());
    expect(bulkUpdateTasks).toHaveBeenCalledWith([CALM, HITL], { status: "done" });
    // Both rows left the pending tray before the server answered.
    expect(screen.getByTestId("task-list-open-empty")).toBeInTheDocument();
    expect(screen.getByTestId("task-list-closed-toggle")).toHaveTextContent("Concluídas (2)");

    resolveBulk({ ok: true });
    await waitFor(() =>
      expect(screen.queryByTestId("task-list-selection")).not.toBeInTheDocument(),
    );
  });
});

describe("SlideOver — mutations", () => {
  it("changes a status through setTaskStatus", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}&task=${CALM}`);

    await user.selectOptions(screen.getByLabelText("Estado"), "in_progress");

    await waitFor(() => expect(setTaskStatus).toHaveBeenCalledWith(CALM, "in_progress"));
  });

  it("adds a subtask through createSubtask", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}&task=${CALM}`);

    await user.type(screen.getByLabelText("Título da subtarefa"), "Passo 1");
    await user.click(screen.getByRole("button", { name: "Juntar" }));

    await waitFor(() =>
      expect(createSubtask).toHaveBeenCalledWith(
        CALM,
        expect.objectContaining({ title: "Passo 1" }),
      ),
    );
  });

  it("edits a task through updateTask", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}&task=${CALM}`);

    await user.click(
      within(screen.getByTestId("task-detail")).getByRole("button", {
        name: "Editar",
      }),
    );
    const form = screen.getByTestId("task-form-edit");
    await user.clear(within(form).getByLabelText("Título"));
    await user.type(within(form).getByLabelText("Título"), "Tarefa renomeada");
    await user.click(within(form).getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(updateTask).toHaveBeenCalledWith(
        CALM,
        expect.objectContaining({ title: "Tarefa renomeada" }),
      ),
    );
  });

  it("deletes only after the confirmation step", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}&task=${CALM}`);

    await user.click(screen.getByRole("button", { name: "Eliminar" }));
    expect(deleteTask).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Confirmar eliminação" }));

    await waitFor(() => expect(deleteTask).toHaveBeenCalledWith(CALM));
  });

  it("saves the project notes through updateProjectNotes", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}`);

    await user.click(screen.getByRole("button", { name: "Editar contexto" }));
    const textarea = screen.getByLabelText("Contexto");
    await user.clear(textarea);
    await user.type(textarea, "Novo contexto");
    await user.click(screen.getAllByRole("button", { name: "Guardar" })[0]!);

    await waitFor(() =>
      expect(updateProjectNotes).toHaveBeenCalledWith(PROJECT, { context_md: "Novo contexto" }),
    );
  });

  /* --------------------------- the multi-add composer ----------------------- */

  it("opens the multi-add composer from the pinned header button", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}`);

    const header = screen
      .getByTestId("slide-over")
      .querySelector<HTMLElement>(".slide-over__header");
    const button = screen.getByTestId("add-tasks");
    expect(header?.contains(button)).toBe(true);
    // "Adicionar tarefas" with the `n` shortcut as a key hint, announced on the button.
    expect(button).toHaveTextContent("Adicionar tarefas");
    expect(button).toHaveAttribute("aria-keyshortcuts", "n");
    expect(button.querySelector("kbd")).toHaveTextContent("n");
    expect(screen.queryByTestId("quick-add-tasks")).not.toBeInTheDocument();

    await user.click(button);

    expect(screen.getByTestId("quick-add-tasks")).toBeInTheDocument();
    // The composer is the panel's only add-task entry point; the duplicate
    // single-task form toggle is gone.
    expect(screen.queryByRole("button", { name: "Nova tarefa" })).not.toBeInTheDocument();
  });

  it("opens the composer with `n`, but never while a field has focus", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}`);

    // An open composer whose textarea has focus owns the key.
    await user.click(screen.getByTestId("add-tasks"));
    await user.type(screen.getByTestId("quick-add-textarea"), "n");
    expect(screen.getByTestId("quick-add-textarea")).toHaveValue("n");
    await user.click(screen.getByTestId("add-tasks"));
    expect(screen.queryByTestId("quick-add-tasks")).not.toBeInTheDocument();

    await user.click(screen.getByRole("heading", { name: "Example Studio" }));
    await user.keyboard("n");

    expect(screen.getByTestId("quick-add-tasks")).toBeInTheDocument();
  });

  // React bubbles keys from a portalled dialog up through the panel that opened
  // it; `n` on a button in the share dialog must not open the composer behind it.
  it("does not open the composer on `n` pressed inside a dialog opened from the panel", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}`);

    await user.click(screen.getByTestId("share-button"));
    const dialog = await screen.findByTestId("share-dialog");
    const button = within(dialog).getAllByRole("button")[0]!;
    button.focus();
    await user.keyboard("n");

    expect(screen.queryByTestId("quick-add-tasks")).not.toBeInTheDocument();
  });

  it("creates a whole batch with one createTasks call and keeps the composer open", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}`);

    await user.click(screen.getByTestId("add-tasks"));
    await user.type(
      screen.getByTestId("quick-add-textarea"),
      "!! Rever contrato{Enter}Marcar reunião #hitl",
    );
    await user.click(screen.getByTestId("quick-add-submit"));

    await waitFor(() => expect(createTasks).toHaveBeenCalledTimes(1));
    expect(createTasks).toHaveBeenCalledWith(PROJECT, [
      expect.objectContaining({ title: "Rever contrato", priority: "urgent" }),
      expect.objectContaining({ title: "Marcar reunião", is_ai_blocker: true }),
    ]);
    expect(screen.getByTestId("quick-add-tasks")).toBeInTheDocument();
  });

  /* ------------------------------- draft rows ------------------------------- */

  it("refuses mutations on a draft row, and accepts them once the snapshot lands", async () => {
    const user = userEvent.setup();
    const REAL = taskId(30);
    let releaseCreate: (value: { ok: true; ids: string[] }) => void = () => {};
    createTasks.mockImplementationOnce(
      () =>
        new Promise<{ ok: true; ids: string[] }>((resolve) => {
          releaseCreate = resolve;
        }),
    );
    currentParams = new URLSearchParams(`project=${PROJECT}`);
    const { rerender } = render(<SlideOver snapshot={snapshot()} agents={AGENTS} />);

    await user.click(screen.getByTestId("add-tasks"));
    await user.type(screen.getByTestId("quick-add-textarea"), "Tarefa nova");
    await user.click(screen.getByTestId("quick-add-submit"));

    // The row paints immediately as an optimistic draft (temp id, marked in the DOM)…
    const box = await screen.findByRole("checkbox", { name: "Concluir Tarefa nova" });
    expect(box.closest("[data-testid='task-item']")).toHaveAttribute("data-optimistic", "1");

    // …and while the create is in flight a mutation is refused honestly instead of
    // reaching the server action and coming back "Estado inválido.".
    await user.click(box);
    expect(setTaskStatus).not.toHaveBeenCalled();

    releaseCreate({ ok: true, ids: [REAL] });

    // The create transition ends: `useOptimistic` reverts to the snapshot, which does not
    // carry the new task yet, so the draft row blinks out…
    await waitFor(() =>
      expect(
        screen.queryByRole("checkbox", { name: "Concluir Tarefa nova" }),
      ).not.toBeInTheDocument(),
    );

    // …until Realtime/revalidate lands the authoritative row (real id) into the snapshot.
    const next = snapshot();
    rerender(
      <SlideOver
        snapshot={{
          ...next,
          tasks: [...next.tasks, makeTask({ id: REAL, project_id: PROJECT, title: "Tarefa nova" })],
        }}
        agents={AGENTS}
      />,
    );

    const realBox = await screen.findByRole("checkbox", { name: "Concluir Tarefa nova" });
    await waitFor(() =>
      expect(realBox.closest("[data-testid='task-item']")).not.toHaveAttribute(
        "data-optimistic",
        "1",
      ),
    );

    await user.click(realBox);
    await waitFor(() => expect(setTaskStatus).toHaveBeenCalledWith(REAL, "done"));
  });

  it("offers the same button as the first row of an empty task list", async () => {
    const user = userEvent.setup();
    renderSlideOver(`project=${EMPTY_PROJECT}`);

    // A project with no tasks: the loud button is repeated where the list would be.
    const empty = screen.getByTestId("add-tasks-empty");
    expect(empty).toBeInTheDocument();
    await user.click(empty);

    expect(screen.getByTestId("quick-add-tasks")).toBeInTheDocument();
    expect(screen.queryByTestId("add-tasks-empty")).not.toBeInTheDocument();
  });

  it("mounts the notes log after the links section", () => {
    renderSlideOver(`project=${PROJECT}`);

    expect(screen.getByTestId("project-notes-log")).toBeInTheDocument();
    expect(listNotes).toHaveBeenCalledWith(PROJECT, { is_money: false });
  });

  it("surfaces a failed action as inline error text", async () => {
    setTaskStatus.mockResolvedValueOnce({
      ok: false,
      error: { code: "not_found", message: "Tarefa não encontrada." },
    } as unknown as { ok: true });
    const user = userEvent.setup();
    renderSlideOver(`project=${PROJECT}&task=${CALM}`);

    await user.selectOptions(screen.getByLabelText("Estado"), "done");

    expect(await screen.findByRole("alert")).toHaveTextContent("Tarefa não encontrada.");
  });

  it("renders the project notes markdown without raw HTML", () => {
    renderSlideOver(`project=${PROJECT}`);

    const notes = screen.getByTestId("project-notes");
    // "# Contexto" is rendered as a heading element, not as literal markdown source.
    expect(within(notes).getByText("O que é.")).toBeInTheDocument();
    expect(within(notes).queryByText(/# Contexto/)).not.toBeInTheDocument();
    // "- Meta um" becomes a real list item.
    expect(within(notes).getByText("Meta um").tagName).toBe("LI");
  });
});
