import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeProject, makeTask, projectId, taskId, uuid } from "@/lib/data/fixtures";

import { answerPage, newPagedQuery, trackPaging } from "@/test/paged-table";

const createClient = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient }));

const { loadSala, ACTIVITY_LIMIT } = await import("./queries");

const NOW = new Date("2026-11-14T10:00:00.000Z");
const P1 = projectId(1);
const P_ARCHIVED = projectId(9);

type Rows = Readonly<Record<string, readonly unknown[]>>;

/**
 * The cookie-backed client. Every builder method chains and the builder is thenable, which is all
 * PostgREST's fluent API needs; a table named in `failing` answers with an error instead.
 */
function mockReads(rows: Rows, failing: readonly string[] = []) {
  const calls: { table: string; method: string; args: unknown[] }[] = [];
  const from = vi.fn((table: string) => {
    const builder: Record<string, unknown> = {};
    const paging = newPagedQuery();
    for (const method of [
      "select",
      "is",
      "neq",
      "order",
      "eq",
      "gte",
      "in",
      "limit",
      "or",
      "not",
      "gt",
    ]) {
      builder[method] = (...args: unknown[]) => {
        calls.push({ table, method, args });
        trackPaging(paging, method, args);
        return builder;
      };
    }
    builder.then = (resolve: (value: unknown) => unknown) =>
      Promise.resolve(
        failing.includes(table)
          ? { data: null, error: { message: `${table} is down` } }
          : { data: answerPage(rows[table] ?? [], paging), error: null },
      ).then(resolve);
    return builder;
  });
  createClient.mockResolvedValue({ from });
  return Object.assign(from, { calls });
}

const ROWS: Rows = {
  projects: [makeProject({ id: P1, name: "Obra" })],
  tasks: [
    makeTask({ id: taskId(1), title: "Minha", project_id: P1, assignee_type: "admin" }),
    makeTask({ id: taskId(2), title: "HITL", project_id: P1, is_ai_blocker: true }),
    // A task of a project the canvas does not show (archived): not on the owner's list.
    makeTask({ id: taskId(3), title: "Arquivada", project_id: P_ARCHIVED, assignee_type: "admin" }),
  ],
  approvals: [],
  task_events: [
    {
      id: 1,
      task_id: taskId(1),
      type: "created",
      actor: "admin",
      payload: {},
      created_at: "2026-11-14T09:00:00.000Z",
    },
  ],
  project_notes: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadSala", () => {
  it("builds every block from the existing tables", async () => {
    const from = mockReads(ROWS);
    const data = await loadSala(NOW);

    expect(new Set(from.mock.calls.map(([table]) => table))).toEqual(
      new Set(["projects", "tasks", "approvals", "task_events", "project_notes", "agents"]),
    );
    expect(data.waiting.ok && data.waiting.data.map((item) => item.title)).toEqual(["HITL"]);
    expect(data.mine.ok && data.mine.data.map((item) => item.task.title)).toEqual(["Minha"]);
    expect(data.projects.ok && data.projects.data).toMatchObject([
      { id: P1, name: "Obra", open: 2, waiting: 1, stalled: false },
    ]);
    expect(data.activity.ok && data.activity.data).toHaveLength(1);
  });

  it("fails one block alone: no task events means no Projetos and no Atividade", async () => {
    mockReads(ROWS, ["task_events"]);
    const data = await loadSala(NOW);

    expect(data.waiting.ok).toBe(true);
    expect(data.mine.ok).toBe(true);
    expect(data.projects.ok).toBe(false);
    expect(data.activity.ok).toBe(false);
  });

  it("never turns a failed approvals read into 'nothing waits'", async () => {
    mockReads(ROWS, ["approvals"]);
    const data = await loadSala(NOW);

    expect(data.waiting.ok).toBe(false);
    // Projetos counts what waits on the owner, so it cannot be right either.
    expect(data.projects.ok).toBe(false);
    expect(data.mine.ok).toBe(true);
    expect(data.activity.ok).toBe(true);
  });

  it("survives a client that throws", async () => {
    createClient.mockResolvedValue({
      from: () => {
        throw new Error("socket closed");
      },
    });
    await expect(loadSala(NOW)).resolves.toEqual({
      waiting: { ok: false },
      mine: { ok: false },
      projects: { ok: false },
      activity: { ok: false },
    });
  });

  it("shows the last 20 events at most", async () => {
    const events = Array.from({ length: 40 }, (_, index) => ({
      id: 100 - index,
      task_id: taskId(1),
      type: "comment",
      actor: "agent:dev",
      payload: { note_md: `nota ${index}` },
      created_at: new Date(NOW.getTime() - index * 60_000).toISOString(),
    }));
    mockReads({ ...ROWS, task_events: events, approvals: [] });
    const data = await loadSala(NOW);
    expect(ACTIVITY_LIMIT).toBe(20);
    expect(data.activity.ok && data.activity.data).toHaveLength(20);
  });

  // The tasks read used to be `select("*")` over every task ever made.
  it("names its columns and bounds every read", async () => {
    const from = mockReads(ROWS);
    await loadSala(NOW);

    const selects = from.calls.filter((call) => call.method === "select");
    expect(selects.map((call) => call.args[0])).not.toContain("*");
    const taskSelect = selects.find((call) => call.table === "tasks")?.args[0] as string;
    expect(taskSelect).not.toMatch(/description_md|result_md|metadata/);
    expect(taskSelect).toContain("is_ai_blocker");

    // Open tasks, plus the ones changed inside the activity window.
    const taskFilter = from.calls.find((call) => call.table === "tasks" && call.method === "or");
    expect(taskFilter?.args[0]).toMatch(/^status\.not\.in\.\(done,cancelled\),updated_at\.gte\./);

    const limited = new Set(
      from.calls.filter((call) => call.method === "limit").map((call) => call.table),
    );
    for (const table of ["tasks", "approvals", "task_events", "project_notes", "agents"]) {
      expect(limited.has(table)).toBe(true);
    }
  });

  it("counts and lists every open task past the 1000-row cap", async () => {
    const many = Array.from({ length: 1200 }, (_, index) =>
      makeTask({ id: uuid(index + 1, "7"), project_id: P1, assignee_type: "admin" }),
    );
    mockReads({ ...ROWS, tasks: many });
    const data = await loadSala(NOW);
    expect(data.waiting.ok).toBe(true);
    expect(data.mine.ok && data.mine.data).toHaveLength(1200);
    expect(data.projects.ok && data.projects.data[0]?.open).toBe(1200);
  });

  // The app's assignee list writes `human` + the owner's agents row, never `admin`.
  it("lists a task assigned to the owner in the app, and nobody else's", async () => {
    const people = [
      {
        id: "owner",
        name: "Alex",
        slug: "owner",
        kind: "human",
        created_at: "2026-01-01T00:00:00Z",
      },
      { id: "rita", name: "Rita", slug: "rita", kind: "human", created_at: "2026-02-01T00:00:00Z" },
    ];
    const rows = {
      ...ROWS,
      agents: people,
      tasks: [
        makeTask({ id: taskId(1), title: "app", assignee_type: "human", assignee_id: "owner" }),
        makeTask({ id: taskId(2), title: "rita's", assignee_type: "human", assignee_id: "rita" }),
      ],
    };
    mockReads(rows);
    const data = await loadSala(NOW);
    expect(data.mine.ok && data.mine.data.map((item) => item.task.title)).toEqual(["app"]);

    // Without the agents nobody can say which rows are the owner's: an error, not a short list.
    mockReads(rows, ["agents"]);
    expect((await loadSala(NOW)).mine.ok).toBe(false);
  });

  // Who asks is the assigned agent, by the name the list shows.
  it("reads the agents' names for who is asking, and does without them", async () => {
    const rows = {
      ...ROWS,
      tasks: [
        makeTask({
          id: taskId(2),
          title: "HITL",
          project_id: P1,
          is_ai_blocker: true,
          origin: "ui",
          assignee_type: "ai",
          assignee_id: "agent-1",
        }),
      ],
      agents: [
        { id: "agent-1", name: "Hermes Dev", slug: "dev", kind: "ai", created_at: "2026-01-01" },
      ],
    };
    mockReads(rows);
    const named = await loadSala(NOW);
    expect(named.waiting.ok && named.waiting.data[0]?.by).toBe("Hermes Dev");

    mockReads(rows, ["agents"]);
    const unnamed = await loadSala(NOW);
    expect(unnamed.waiting.ok && unnamed.waiting.data[0]?.by).toBeNull();
  });

  it("asks for an approval's context from the task it blocks", async () => {
    mockReads({
      ...ROWS,
      approvals: [
        {
          id: uuid(1, "5"),
          task_id: taskId(2),
          question: "Publico?",
          created_at: "2026-11-14T08:00:00.000Z",
        },
      ],
    });
    const data = await loadSala(NOW);
    expect(data.waiting.ok && data.waiting.data).toMatchObject([
      { kind: "approval", title: "Publico?", projectName: "Obra" },
    ]);
  });
});
