import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeTask, projectId, taskId, uuid } from "@/lib/data/fixtures";
import type { FeedItem } from "@/lib/activity/feed";
import type { MineItem, ProjectSummary, WaitingItem } from "@/lib/sala/model";

const setTaskStatus = vi.fn();
vi.mock("@/actions/tasks", () => ({ setTaskStatus }));

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const toast = { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() };
vi.mock("@/components/shell/Toaster", () => ({ useToast: () => toast }));

const { WaitingBlock } = await import("./WaitingBlock");
const { MineBlock } = await import("./MineBlock");
const { ProjectsBlock } = await import("./ProjectsBlock");
const { ActivityBlock } = await import("./ActivityBlock");

/** Saturday 14 Nov 2026, 10:00 in Lisbon. */
const NOW = "2026-11-14T10:00:00.000Z";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const at = (offsetMs: number): string => new Date(Date.parse(NOW) + offsetMs).toISOString();

const P1 = projectId(1);
const FAILED = { ok: false } as const;
const ok = <T,>(data: T) => ({ ok: true, data }) as const;

beforeEach(() => {
  vi.clearAllMocks();
  setTaskStatus.mockResolvedValue({ ok: true });
});

/* -------------------------------------------------------------------------- */

const waiting = (n: number): WaitingItem => ({
  kind: n % 2 === 0 ? "task" : "approval",
  id: uuid(n, "5"),
  taskId: taskId(n),
  title: `Pedido ${n}`,
  by: "Atlas",
  projectId: P1,
  projectName: "Obra",
  since: at(-n * HOUR),
});

describe("WaitingBlock — Esperam por mim", () => {
  it("is a calm line when nothing waits, with the count at 0 / 5", () => {
    render(<WaitingBlock result={ok([])} now={NOW} />);
    expect(screen.getByRole("heading", { name: "Esperam por mim" })).toBeInTheDocument();
    expect(screen.getByTestId("sala-waiting-empty")).toHaveTextContent("Nada à tua espera");
    expect(screen.getByTestId("sala-queue")).toHaveTextContent("0 / 5");
    expect(screen.getByTestId("sala-queue")).toHaveAttribute("data-state", "ok");
  });

  it("lists what is asked, by whom, where and for how long; each row opens it", () => {
    render(<WaitingBlock result={ok([waiting(1), waiting(2)])} now={NOW} />);
    const rows = screen.getAllByTestId("sala-waiting-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Pedido 1");
    expect(rows[0]).toHaveTextContent("de Atlas");
    expect(rows[0]).toHaveTextContent("em Obra");
    expect(rows[0]).toHaveTextContent("à espera há 1 h");
    expect(rows[0]).toHaveAccessibleName("Pedido 1 de Atlas em Obra à espera há 1 h");
    expect(rows[0]?.getAttribute("href")).toMatch(/^\/approvals#approval-/);
    expect(rows[1]).toHaveAttribute("href", `/?view=list&project=${P1}&task=${taskId(2)}`);
    expect(screen.getByTestId("sala-queue")).toHaveTextContent("2 / 5");
  });

  // An unfiled HITL task opens the inbox drawer on itself; no asker, no "de".
  it("links an unfiled task to the inbox and leaves out an unknown asker", () => {
    const unfiled = { ...waiting(2), by: null, projectId: null, projectName: null };
    render(<WaitingBlock result={ok([unfiled])} now={NOW} />);
    const row = screen.getByTestId("sala-waiting-row");
    expect(row).toHaveAttribute("href", `/?view=list&inbox=1&task=${taskId(2)}`);
    expect(row).not.toHaveTextContent(/\bde\b/);
    expect(row).toHaveAccessibleName("Pedido 2 à espera há 2 h");
  });

  it("says the queue is full at five and turns to the urgency colour past it", () => {
    const { rerender } = render(
      <WaitingBlock result={ok([1, 2, 3, 4, 5].map(waiting))} now={NOW} />,
    );
    expect(screen.getByTestId("sala-queue")).toHaveAttribute("data-state", "full");
    expect(screen.getByTestId("sala-queue")).toHaveTextContent("5 / 5fila cheia");

    rerender(<WaitingBlock result={ok([1, 2, 3, 4, 5, 6].map(waiting))} now={NOW} />);
    expect(screen.getByTestId("sala-queue")).toHaveAttribute("data-state", "over");
    expect(screen.getByTestId("sala-queue")).toHaveClass("text-terracotta");
  });

  it("shows a failed read as an error with a retry, never as an empty block", async () => {
    const user = userEvent.setup();
    render(<WaitingBlock result={FAILED} now={NOW} />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Não foi possível ler o que espera por ti.",
    );
    expect(screen.queryByTestId("sala-waiting-empty")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sala-queue")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(refresh).toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */

const mine = (n: number, overrides: Partial<MineItem> = {}): MineItem => ({
  task: makeTask({
    id: taskId(n),
    title: `Tarefa ${n}`,
    assignee_type: "admin",
    project_id: P1,
    status: "in_progress",
  }),
  projectName: "Obra",
  bucket: "none",
  ...overrides,
});

describe("MineBlock — Para mim", () => {
  it("says what will appear when Alex has no open task", () => {
    render(<MineBlock result={ok([])} now={NOW} />);
    expect(screen.getByTestId("sala-mine-empty")).toHaveTextContent("Não tens tarefas abertas");
  });

  it("lists the tasks with their deadline and project, each opening its panel", () => {
    const overdue = mine(1, {
      bucket: "overdue",
      task: makeTask({ id: taskId(1), title: "Pagar a luz", deadline_at: at(-3 * DAY) }),
      projectName: null,
    });
    render(<MineBlock result={ok([overdue, mine(2)])} now={NOW} />);
    const rows = screen.getAllByTestId("sala-mine-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute("data-bucket", "overdue");
    expect(within(rows[0]!).getByText("atrasada 3 d")).toHaveClass("text-terracotta");
    expect(within(rows[0]!).getByRole("link")).toHaveAttribute(
      "href",
      // An unfiled task opens the inbox drawer on itself.
      `/?view=list&inbox=1&task=${taskId(1)}`,
    );
    expect(rows[1]).toHaveTextContent("em Obra");
    expect(screen.getByText("2 abertas")).toBeInTheDocument();
  });

  it("shows ten rows and opens the rest in place", async () => {
    const user = userEvent.setup();
    render(<MineBlock result={ok(Array.from({ length: 13 }, (_, i) => mine(i + 1)))} now={NOW} />);
    expect(screen.getAllByTestId("sala-mine-row")).toHaveLength(10);
    await user.click(screen.getByRole("button", { name: "Mostrar mais 3" }));
    expect(screen.getAllByTestId("sala-mine-row")).toHaveLength(13);
    expect(screen.getByTestId("sala-mine-more")).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "Mostrar menos" }));
    expect(screen.getAllByTestId("sala-mine-row")).toHaveLength(10);
  });

  it("ticks a task done at once, through the list's action and toast, with Anular", async () => {
    const user = userEvent.setup();
    let resolve: (value: { ok: true }) => void = () => {};
    setTaskStatus.mockImplementationOnce(
      () => new Promise<{ ok: true }>((done) => (resolve = done)),
    );
    render(<MineBlock result={ok([mine(1)])} now={NOW} />);

    await user.click(screen.getByRole("checkbox", { name: "Concluir Tarefa 1" }));
    // Optimistic: painted done while the write is in flight.
    expect(screen.getByTestId("sala-mine-row")).toHaveAttribute("data-done", "true");
    expect(setTaskStatus).toHaveBeenCalledWith(taskId(1), "done");

    await act(async () => resolve({ ok: true }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const [message, action] = toast.success.mock.calls[0] as [
      string,
      { label: string; onClick: () => void },
    ];
    expect(message).toBe("Tarefa concluída.");
    expect(action.label).toBe("Anular");

    // Anular puts it back where it was (in progress), not always to "todo".
    action.onClick();
    await waitFor(() => expect(setTaskStatus).toHaveBeenLastCalledWith(taskId(1), "in_progress"));
  });

  it("puts the tick back and says why when the write fails", async () => {
    const user = userEvent.setup();
    setTaskStatus.mockResolvedValueOnce({
      ok: false,
      error: { code: "not_found", message: "Tarefa não encontrada." },
    });
    render(<MineBlock result={ok([mine(1)])} now={NOW} />);

    await user.click(screen.getByRole("checkbox", { name: "Concluir Tarefa 1" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Tarefa não encontrada."));
    expect(screen.getByTestId("sala-mine-row")).not.toHaveAttribute("data-done");
  });

  it("shows a failed read as an error", () => {
    render(<MineBlock result={FAILED} now={NOW} />);
    expect(screen.getByTestId("sala-mine-error")).toHaveTextContent(
      "Não foi possível ler as tuas tarefas.",
    );
  });
});

/* -------------------------------------------------------------------------- */

const projectRow = (overrides: Partial<ProjectSummary>): ProjectSummary => ({
  id: P1,
  name: "Obra",
  open: 3,
  waiting: 0,
  agents: 1,
  lastActivityAt: at(-2 * HOUR),
  stalled: false,
  ...overrides,
});

describe("ProjectsBlock — Projetos", () => {
  it("says what will appear when there is no active project", () => {
    render(<ProjectsBlock result={ok([])} now={NOW} />);
    expect(screen.getByTestId("sala-projects-empty")).toHaveTextContent(
      "Ainda não há projetos ativos",
    );
  });

  it("is a table: name opening the panel, the figures, the last activity", () => {
    render(<ProjectsBlock result={ok([projectRow({ waiting: 2 })])} now={NOW} />);
    const table = screen.getByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual(["Projeto", "Abertas", "Esperam", "Agentes", "Atividade"]);
    const row = screen.getByTestId("sala-project-row");
    expect(within(row).getByRole("link", { name: "Obra" })).toHaveAttribute(
      "href",
      `/?view=list&project=${P1}`,
    );
    expect(row).toHaveTextContent("há 2 h");
    expect(within(row).getByTitle("Pedidos à tua espera")).toHaveClass("text-orange");
    expect(within(row).queryByText("Parado")).not.toBeInTheDocument();
  });

  it("marks a parado project with the one status pill", () => {
    render(
      <ProjectsBlock
        result={ok([projectRow({ stalled: true, lastActivityAt: at(-12 * DAY) })])}
        now={NOW}
      />,
    );
    const row = screen.getByTestId("sala-project-row");
    expect(row).toHaveAttribute("data-stalled", "true");
    expect(within(row).getByText("Parado")).toHaveAttribute("data-tone", "orange");
    expect(row).toHaveTextContent("há 12 d");
  });

  it("shows a failed read as an error", () => {
    render(<ProjectsBlock result={FAILED} now={NOW} />);
    expect(screen.getByTestId("sala-projects-error")).toHaveAttribute("role", "alert");
  });

  // Projects with nothing open were rows of zeros and "—".
  it("lists only the projects with something open; the rest are one line to the canvas", () => {
    render(
      <ProjectsBlock
        result={ok([
          projectRow({ id: projectId(1), name: "Obra" }),
          projectRow({ id: projectId(2), name: "Parada", open: 0, agents: 0 }),
          projectRow({ id: projectId(3), name: "Calma", open: 0, agents: 0 }),
        ])}
        now={NOW}
      />,
    );
    expect(screen.getAllByTestId("sala-project-row")).toHaveLength(1);
    expect(screen.queryByText("Parada")).toBeNull();
    const idle = within(screen.getByTestId("sala-projects-idle")).getByRole("link");
    expect(idle).toHaveTextContent("2 projetos sem tarefas abertas");
    expect(idle).toHaveAttribute("href", "/?view=canvas");
  });

  it("says so when no project has anything open, and still counts them", () => {
    render(<ProjectsBlock result={ok([projectRow({ open: 0, agents: 0 })])} now={NOW} />);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByTestId("sala-projects-empty")).toHaveTextContent(
      "Nenhum projeto tem tarefas abertas",
    );
    expect(screen.getByTestId("sala-projects-idle")).toHaveTextContent(
      "1 projeto sem tarefas abertas",
    );
  });
});

/* -------------------------------------------------------------------------- */

const event = (id: number, overrides: Partial<FeedItem>): FeedItem => ({
  id,
  type: "status",
  actor: "agent:dev",
  created_at: at(-HOUR),
  task_id: taskId(id),
  task_title: `Tarefa ${id}`,
  project_id: P1,
  project_name: "Obra",
  detail: "Em curso",
  actor_name: null,
  ...overrides,
});

describe("ActivityBlock — Atividade", () => {
  it("says what will appear before anything happened", () => {
    render(<ActivityBlock result={ok([])} now={NOW} />);
    expect(screen.getByTestId("sala-activity-empty")).toHaveTextContent(
      "Ainda não há atividade registada",
    );
  });

  it("groups the last events by day, in the Atividade page's words, with the way to it", () => {
    render(
      <ActivityBlock
        result={ok([
          event(2, { created_at: at(-HOUR) }),
          event(1, { created_at: at(-DAY), actor: "admin", type: "created", detail: null }),
        ])}
        now={NOW}
      />,
    );
    const list = screen.getByTestId("sala-activity-list");
    // The page's own day log, its days one level under the block's h2.
    expect(within(list).getByRole("heading", { level: 3, name: "Hoje" })).toBeInTheDocument();
    expect(within(list).getByRole("heading", { level: 3, name: "Ontem" })).toBeInTheDocument();
    // An agent keeps its kind.
    expect(list).toHaveTextContent("Agente dev mudou o estado Tarefa 2");
    expect(within(list).getAllByRole("time")[0]).toHaveAttribute("title");
    expect(list).toHaveTextContent("Alex criou a tarefa Tarefa 1");
    expect(screen.getByRole("link", { name: "Ver toda a atividade" })).toHaveAttribute(
      "href",
      "/activity",
    );
  });

  // An unknown type is a pt-PT phrase; its raw name sits apart, muted mono, never in it.
  it("words an unknown event type in pt-PT and keeps its raw name out of the sentence", () => {
    render(
      <ActivityBlock
        result={ok([event(3, { actor: "system", type: "weird.custom_type", detail: null })])}
        now={NOW}
      />,
    );
    const sentence = within(screen.getByTestId("sala-activity-list")).getByTestId(
      "activity-sentence",
    );
    expect(sentence).toHaveTextContent(/^Sistema registou um evento Tarefa 3$/);
    expect(sentence).not.toHaveTextContent("weird");
    const raw = screen.getByTestId("activity-raw-type");
    expect(raw).toHaveTextContent("weird.custom_type");
    expect(raw.closest(".font-mono")).not.toBeNull();
    expect(sentence.contains(raw)).toBe(false);
  });

  it("shows a failed read as an error", () => {
    render(<ActivityBlock result={FAILED} now={NOW} />);
    expect(screen.getByTestId("sala-activity-error")).toHaveTextContent(
      "Não foi possível ler a atividade.",
    );
  });
});
