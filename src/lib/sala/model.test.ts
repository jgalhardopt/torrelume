import { describe, expect, it } from "vitest";

import { makeProject, makeTask, projectId, taskId, uuid } from "@/lib/data/fixtures";

import {
  MINE_VISIBLE,
  QUEUE_CAP,
  STALLED_AFTER_MS,
  buildMine,
  buildProjects,
  buildWaiting,
  askerOf,
  splitProjects,
  tallyWaiting,
  deadlineBucket,
  isStalled,
  lastActivityByProject,
  projectHref,
  queueCount,
  salaSummary,
  sortMine,
  sortProjects,
  sortWaiting,
  taskHref,
  waitingHref,
  type ProjectSummary,
  type SalaAgent,
  type SalaApproval,
  type WaitingItem,
} from "./model";

/** Saturday 14 Nov 2026, 10:00 in Lisbon (UTC+0 in winter). */
const NOW = new Date("2026-11-14T10:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const at = (offsetMs: number): string => new Date(NOW.getTime() + offsetMs).toISOString();

const P1 = projectId(1);
const P2 = projectId(2);
const P3 = projectId(3);
const approvalId = (n: number): string => uuid(n, "5");

const project = (id: string, name: string, overrides = {}) =>
  makeProject({ id, name, ...overrides });

const agent = (id: string, name: string, kind: "ai" | "human", slug = id): SalaAgent => ({
  id,
  name,
  slug,
  kind,
  created_at: "2026-01-01T00:00:00.000Z",
});

describe("isStalled — the 'parado' rule", () => {
  it("is parado with open tasks and no activity for 7 days or more", () => {
    expect(isStalled(2, at(-STALLED_AFTER_MS), NOW)).toBe(true);
    expect(isStalled(2, at(-12 * DAY), NOW)).toBe(true);
  });

  it("is not parado a minute before the 7 days are up", () => {
    expect(isStalled(2, at(-STALLED_AFTER_MS + 60_000), NOW)).toBe(false);
    expect(isStalled(1, at(-HOUR), NOW)).toBe(false);
  });

  it("is never parado without open tasks, however quiet", () => {
    expect(isStalled(0, at(-90 * DAY), NOW)).toBe(false);
    expect(isStalled(0, null, NOW)).toBe(false);
  });

  it("is parado with open tasks and no activity recorded at all", () => {
    expect(isStalled(3, null, NOW)).toBe(true);
    expect(isStalled(3, "not a date", NOW)).toBe(true);
  });
});

describe("queueCount — the five-item cap", () => {
  it("counts against five", () => {
    expect(QUEUE_CAP).toBe(5);
    expect(queueCount(0)).toEqual({ label: "0 / 5", state: "ok" });
    expect(queueCount(3)).toEqual({ label: "3 / 5", state: "ok" });
  });

  it("is full at five and over past it", () => {
    expect(queueCount(5)).toEqual({ label: "5 / 5", state: "full" });
    expect(queueCount(6)).toEqual({ label: "6 / 5", state: "over" });
    expect(queueCount(12)).toEqual({ label: "12 / 5", state: "over" });
  });

  it("never prints a negative or fractional count", () => {
    expect(queueCount(-1).label).toBe("0 / 5");
    expect(queueCount(Number.NaN).label).toBe("0 / 5");
    expect(queueCount(2.7).label).toBe("2 / 5");
  });
});

describe("Esperam por mim — buildWaiting / sortWaiting", () => {
  const projects = [project(P1, "Obra"), project(P2, "Site")];
  const asked = makeTask({
    id: taskId(1),
    title: "Pedido do Atlas",
    project_id: P1,
    is_ai_blocker: true,
    status: "blocked",
    assignee_type: "admin",
    origin: "atlas",
    source: "atlas",
    created_at: at(-5 * HOUR),
  });
  const hitl = makeTask({
    id: taskId(2),
    title: "Aprovar o texto",
    project_id: P2,
    is_ai_blocker: true,
    status: "review",
    origin: "mcp",
    source: "agent:builder-1",
    created_at: at(-2 * DAY),
  });
  const closedHitl = makeTask({
    id: taskId(3),
    title: "Já resolvido",
    is_ai_blocker: true,
    status: "done",
  });
  const plain = makeTask({ id: taskId(4), title: "Sem HITL", assignee_type: "admin" });
  const approval: SalaApproval = {
    id: approvalId(1),
    task_id: taskId(1),
    question: "Envio do noreply@?",
    created_at: at(-3 * HOUR),
  };

  it("lists pending approvals and open HITL tasks, oldest first", () => {
    const items = buildWaiting([approval], [asked, hitl, closedHitl, plain], projects);
    expect(items.map((item) => [item.kind, item.title])).toEqual([
      ["task", "Aprovar o texto"],
      ["approval", "Envio do noreply@?"],
    ]);
  });

  it("never lists a task twice: its pending approval stands for it", () => {
    const items = buildWaiting([approval], [asked], projects);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "approval", taskId: taskId(1) });
  });

  it("says who asks, in which project and since when", () => {
    const [first, second] = buildWaiting([approval], [asked, hitl], projects);
    // No assignee on either: the creator speaks, an agent with its kind.
    expect(first).toMatchObject({
      by: "Agente builder-1",
      projectName: "Site",
      since: hitl.created_at,
    });
    expect(second).toMatchObject({ by: "Atlas", projectName: "Obra", since: approval.created_at });
  });

  // The asker is the one blocked (the assignee), not the task's creator: "from the owner"
  // on something the owner must answer said nothing, and a seed task said "de seed".
  it("names the assigned agent as the asker, by the list's name", () => {
    const agents = [agent("agent-1", "Hermes Dev", "ai")];
    const fromOwner = makeTask({
      id: taskId(5),
      title: "Sign off the new copy",
      is_ai_blocker: true,
      status: "blocked",
      origin: "ui",
      assignee_type: "ai",
      assignee_id: "agent-1",
    });
    const [item] = buildWaiting([], [fromOwner], projects, agents);
    expect(item?.by).toBe("Hermes Dev");

    // The same request with its approval row: still the agent, never the owner.
    const [asking] = buildWaiting(
      [{ ...approval, task_id: taskId(5) }],
      [fromOwner],
      projects,
      agents,
    );
    expect(asking?.by).toBe("Hermes Dev");
  });

  // A task assigned in the app carries `human` and the owner's `agents` row, never `admin`.
  it("does not name the owner as the asker of a blocked task assigned to them in the app", () => {
    const agents = [agent("owner-row", "Alex", "human", "owner")];
    const task = makeTask({
      id: taskId(6),
      is_ai_blocker: true,
      origin: "ui",
      assignee_type: "human",
      assignee_id: "owner-row",
    });
    expect(buildWaiting([], [task], projects, agents)[0]?.by).toBeNull();
  });

  it("never names Alex as the one asking him, nor guesses an unknown agent", () => {
    const mine = makeTask({
      id: taskId(6),
      is_ai_blocker: true,
      origin: "ui",
      assignee_type: "admin",
    });
    expect(buildWaiting([], [mine], projects)[0]?.by).toBeNull();

    // Assigned to an agent whose name did not load: no name rather than the creator's.
    const unnamed = makeTask({
      id: taskId(7),
      is_ai_blocker: true,
      origin: "mcp",
      source: "agent:builder-1",
      assignee_type: "ai",
      assignee_id: "agent-2",
    });
    expect(buildWaiting([], [unnamed], projects)[0]?.by).toBeNull();
  });

  it("falls back to the creator, in the Atividade's words, when no one is assigned", () => {
    const by = (overrides: Partial<Parameters<typeof makeTask>[0]>) =>
      askerOf(
        makeTask({ id: taskId(8), is_ai_blocker: true, assignee_type: "unassigned", ...overrides }),
        new Map(),
      );
    expect(by({ origin: "seed" })).toBe("Sistema");
    expect(by({ origin: "mcp", source: "agent:owner" })).toBe("Agente owner");
    expect(by({ origin: "atlas" })).toBe("Atlas");
    expect(by({ origin: "share" })).toBe("Convidado");
    expect(by({ origin: "webhook", source: "n8n" })).toBe("n8n");
    expect(by({ origin: "ui" })).toBeNull();
    expect(askerOf(undefined, new Map())).toBeNull();
  });

  it("keeps an approval whose task is gone, with no asker and no project", () => {
    const [item] = buildWaiting([approval], [], projects);
    expect(item).toMatchObject({ kind: "approval", by: null, projectId: null, projectName: null });
  });

  it("breaks a tie with the approval first, then by id", () => {
    const same = at(-HOUR);
    const base = { taskId: taskId(9), title: "x", by: null, projectId: null, projectName: null };
    const items: WaitingItem[] = [
      { ...base, kind: "task", id: taskId(8), since: same },
      { ...base, kind: "approval", id: approvalId(2), since: same },
      { ...base, kind: "task", id: taskId(7), since: same },
    ];
    expect(sortWaiting(items).map((item) => item.id)).toEqual([
      approvalId(2),
      taskId(7),
      taskId(8),
    ]);
  });
});

describe("Para mim — deadlineBucket / sortMine / buildMine", () => {
  it("buckets a deadline as overdue, today (Lisbon), later or none", () => {
    expect(deadlineBucket(at(-60_000), NOW)).toBe("overdue");
    expect(deadlineBucket(at(13 * HOUR), NOW)).toBe("today"); // 23:00 Lisbon
    expect(deadlineBucket(at(14 * HOUR + 60_000), NOW)).toBe("later"); // 00:01 tomorrow
    expect(deadlineBucket(null, NOW)).toBe("none");
  });

  it("puts overdue first, then due today, then by deadline, then the rest", () => {
    const tasks = [
      makeTask({ id: taskId(1), title: "sem prazo, alta", priority: "high" }),
      makeTask({ id: taskId(2), title: "depois de amanhã", deadline_at: at(2 * DAY) }),
      makeTask({ id: taskId(3), title: "hoje à noite", deadline_at: at(10 * HOUR) }),
      makeTask({ id: taskId(4), title: "atrasada 1 h", deadline_at: at(-HOUR) }),
      makeTask({ id: taskId(5), title: "amanhã", deadline_at: at(DAY) }),
      makeTask({ id: taskId(6), title: "atrasada 3 d", deadline_at: at(-3 * DAY) }),
      makeTask({ id: taskId(7), title: "hoje já", deadline_at: at(HOUR) }),
      makeTask({ id: taskId(8), title: "sem prazo, baixa", priority: "low" }),
    ];
    expect(sortMine(tasks, NOW).map((task) => task.title)).toEqual([
      "atrasada 3 d",
      "atrasada 1 h",
      "hoje já",
      "hoje à noite",
      "amanhã",
      "depois de amanhã",
      "sem prazo, alta",
      "sem prazo, baixa",
    ]);
  });

  it("breaks a same-deadline tie by priority, then age", () => {
    const deadline = at(DAY);
    const tasks = [
      makeTask({
        id: taskId(1),
        title: "média nova",
        deadline_at: deadline,
        created_at: at(-HOUR),
      }),
      makeTask({ id: taskId(2), title: "urgente", deadline_at: deadline, priority: "urgent" }),
      makeTask({
        id: taskId(3),
        title: "média velha",
        deadline_at: deadline,
        created_at: at(-DAY),
      }),
    ];
    expect(sortMine(tasks, NOW).map((task) => task.title)).toEqual([
      "urgente",
      "média velha",
      "média nova",
    ]);
  });

  it("keeps Alex's open tasks only, leaving HITL ones to Esperam por mim", () => {
    const tasks = [
      makeTask({ id: taskId(1), title: "minha", assignee_type: "admin", project_id: P1 }),
      makeTask({ id: taskId(2), title: "feita", assignee_type: "admin", status: "done" }),
      makeTask({ id: taskId(3), title: "cancelada", assignee_type: "admin", status: "cancelled" }),
      makeTask({ id: taskId(4), title: "do agente", assignee_type: "ai" }),
      makeTask({ id: taskId(5), title: "HITL", assignee_type: "admin", is_ai_blocker: true }),
      makeTask({ id: taskId(6), title: "inbox", assignee_type: "admin", status: "inbox" }),
    ];
    const mine = buildMine(tasks, [project(P1, "Obra")], NOW);
    expect(mine.map((item) => item.task.title)).toEqual(["minha", "inbox"]);
    expect(mine[0]).toMatchObject({ projectName: "Obra", bucket: "none" });
    expect(mine[1]?.projectName).toBeNull();
  });

  it("sends the client the row without its long text", () => {
    const [item] = buildMine(
      [
        makeTask({
          id: taskId(1),
          assignee_type: "admin",
          description_md: "x".repeat(5000),
          result_md: "resultado",
          metadata: { big: true },
        }),
      ],
      [],
      NOW,
    );
    expect(item?.task).toMatchObject({ description_md: "", result_md: null, metadata: {} });
  });

  it("shows about ten rows before 'Mostrar mais'", () => {
    expect(MINE_VISIBLE).toBe(10);
  });
});

describe("Projetos — lastActivityByProject / buildProjects / sortProjects", () => {
  it("takes the latest of task changes, task events, notes and phase changes", () => {
    const projects = [
      project(P1, "A", { phase_updated_at: at(-DAY) }),
      project(P2, "B"),
      project(P3, "C"),
    ];
    const tasks = [
      makeTask({ id: taskId(1), project_id: P1, updated_at: at(-3 * DAY) }),
      makeTask({ id: taskId(2), project_id: P2, updated_at: at(-9 * DAY) }),
    ];
    const last = lastActivityByProject({
      projects,
      tasks,
      // A comment does not touch the task row; it still counts.
      events: [{ task_id: taskId(2), created_at: at(-2 * HOUR) }],
      notes: [{ project_id: P3, created_at: at(-5 * DAY) }],
    });
    expect(last.get(P1)).toBe(at(-DAY));
    expect(last.get(P2)).toBe(at(-2 * HOUR));
    expect(last.get(P3)).toBe(at(-5 * DAY));
  });

  it("ignores an event whose task it does not know", () => {
    const last = lastActivityByProject({
      projects: [project(P1, "A")],
      tasks: [],
      events: [{ task_id: taskId(99), created_at: at(0) }],
      notes: [],
    });
    expect(last.size).toBe(0);
  });

  it("counts open, waiting and agent-working tasks per active project, and marks parado", () => {
    const projects = [
      project(P1, "Ativo"),
      project(P2, "Parado"),
      project(P3, "Em pausa", { status: "paused" }),
    ];
    const tasks = [
      makeTask({
        id: taskId(1),
        project_id: P1,
        status: "in_progress",
        assignee_type: "ai",
        updated_at: at(-HOUR),
      }),
      makeTask({ id: taskId(2), project_id: P1, status: "done", updated_at: at(-HOUR) }),
      makeTask({ id: taskId(3), project_id: P1, status: "todo", updated_at: at(-HOUR) }),
      makeTask({ id: taskId(4), project_id: P2, status: "todo", updated_at: at(-10 * DAY) }),
      makeTask({ id: taskId(5), project_id: P3, status: "todo", updated_at: at(-HOUR) }),
    ];
    const waiting: WaitingItem[] = [
      {
        kind: "approval",
        id: approvalId(1),
        taskId: taskId(3),
        title: "?",
        by: null,
        projectId: P1,
        projectName: "Ativo",
        since: at(-HOUR),
      },
    ];
    const rows = buildProjects({ projects, tasks, waiting, events: [], notes: [], now: NOW });
    expect(rows.map((row) => row.name)).toEqual(["Ativo", "Parado"]);
    expect(rows[0]).toMatchObject({ open: 2, waiting: 1, agents: 1, stalled: false });
    expect(rows[1]).toMatchObject({ open: 1, waiting: 0, agents: 0, stalled: true });
  });

  it("splits the projects with something open from the idle ones", () => {
    const row = (name: string, open: number, waiting = 0): ProjectSummary => ({
      id: name,
      name,
      open,
      waiting,
      agents: 0,
      lastActivityAt: null,
      stalled: false,
    });
    const { busy, idle } = splitProjects([row("a", 2), row("b", 0), row("c", 0, 1), row("d", 0)]);
    expect(busy.map((r) => r.name)).toEqual(["a", "c"]);
    expect(idle).toBe(2);
  });

  it("orders waiting on Alex first, then parado, then the most recent activity", () => {
    const row = (name: string, overrides: Partial<ProjectSummary>): ProjectSummary => ({
      id: name,
      name,
      open: 1,
      waiting: 0,
      agents: 0,
      lastActivityAt: null,
      stalled: false,
      ...overrides,
    });
    const rows = [
      row("recente", { lastActivityAt: at(-HOUR) }),
      row("parado", { stalled: true, lastActivityAt: at(-20 * DAY) }),
      row("sem atividade", { open: 0 }),
      row("espera, antigo", { waiting: 1, lastActivityAt: at(-3 * DAY) }),
      row("ontem", { lastActivityAt: at(-DAY) }),
      row("espera, recente", { waiting: 2, lastActivityAt: at(-2 * HOUR) }),
      row("parado e espera", { waiting: 1, stalled: true, lastActivityAt: at(-9 * DAY) }),
    ];
    expect(sortProjects(rows).map((r) => r.name)).toEqual([
      "espera, recente",
      "espera, antigo",
      "parado e espera",
      "parado",
      "recente",
      "ontem",
      "sem atividade",
    ]);
  });
});

describe("links", () => {
  it("opens a task in its panel over the list, as the list does", () => {
    expect(taskHref({ id: taskId(1), project_id: P1 })).toBe(
      `/?view=list&project=${P1}&task=${taskId(1)}`,
    );
  });

  // An unfiled task has no project panel; it opens the inbox drawer on itself.
  it("opens an unfiled task in the inbox drawer, waiting rows included", () => {
    expect(taskHref({ id: taskId(1), project_id: null })).toBe(
      `/?view=list&inbox=1&task=${taskId(1)}`,
    );
    const base = { taskId: taskId(1), title: "?", by: null, projectName: null, since: at(0) };
    expect(waitingHref({ ...base, kind: "task", id: taskId(1), projectId: null })).toBe(
      `/?view=list&inbox=1&task=${taskId(1)}`,
    );
  });

  it("opens a project's panel, and an approval on Aprovações", () => {
    expect(projectHref(P2)).toBe(`/?view=list&project=${P2}`);
    const base = { taskId: taskId(1), title: "?", by: null, projectName: null, since: at(0) };
    expect(waitingHref({ ...base, kind: "approval", id: approvalId(1), projectId: P1 })).toBe(
      `/approvals#approval-${approvalId(1)}`,
    );
    expect(waitingHref({ ...base, kind: "task", id: taskId(1), projectId: P1 })).toBe(
      `/?view=list&project=${P1}&task=${taskId(1)}`,
    );
  });
});

describe("salaSummary", () => {
  const w = (approvals: number, blocked: number) => ({ approvals, blocked });

  // The approval requests are the bar's "Aprovações n"; blocked tasks are apart.
  it("names what waits by kind, then Alex's tasks", () => {
    expect(salaSummary(NOW, w(3, 0), 5)).toBe(
      "14 nov 2026. 3 pedidos de aprovação à tua espera, 5 tarefas para ti.",
    );
    expect(salaSummary(NOW, w(3, 1), 1)).toBe(
      "14 nov 2026. 3 pedidos de aprovação e 1 tarefa bloqueada sem pedido à tua espera, 1 tarefa para ti.",
    );
    expect(salaSummary(NOW, w(1, 2), 0)).toBe(
      "14 nov 2026. 1 pedido de aprovação e 2 tarefas bloqueadas sem pedido à tua espera, nenhuma tarefa para ti.",
    );
    expect(salaSummary(NOW, w(0, 1), 2)).toBe(
      "14 nov 2026. 1 tarefa bloqueada sem pedido à tua espera, 2 tarefas para ti.",
    );
    expect(salaSummary(NOW, w(0, 0), 0)).toBe(
      "14 nov 2026. Nada à tua espera, nenhuma tarefa para ti.",
    );
  });

  it("leaves out the count of a block that failed", () => {
    expect(salaSummary(NOW, null, 2)).toBe("14 nov 2026. 2 tarefas para ti.");
    expect(salaSummary(NOW, null, 0)).toBe("14 nov 2026. Nenhuma tarefa para ti.");
    expect(salaSummary(NOW, w(4, 0), null)).toBe(
      "14 nov 2026. 4 pedidos de aprovação à tua espera.",
    );
    expect(salaSummary(NOW, null, null)).toBe("14 nov 2026.");
  });

  it("tallies the waiting items by kind", () => {
    expect(tallyWaiting([{ kind: "approval" }, { kind: "task" }, { kind: "approval" }])).toEqual({
      approvals: 2,
      blocked: 1,
    });
  });
});
