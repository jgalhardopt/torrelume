/**
 * Mocking style mirrors `src/actions/tasks.test.ts`: a chainable `supabase.from(...)`
 * stand-in keyed by table, plus a mocked `getAdminUser`/`revalidatePath`. Extended here with a
 * per-table result *queue* because `delegateTask`/`undelegateTask` hit the `tasks` table twice
 * (a read, then a write) with different shapes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const revalidatePath = vi.fn();
const postKanbanAction = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/hermes/client", () => ({ postKanbanAction }));
const loadCardHistory = vi.fn();
vi.mock("@/lib/hermes/card", async (original) => ({
  ...(await original<typeof import("@/lib/hermes/card")>()),
  loadCardHistory,
}));

const { delegateTask, undelegateTask } = await import("./delegate");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const TASK = "22222222-2222-4222-8222-222222222222";
const AI_AGENT = "33333333-3333-4333-8333-333333333333";
const HUMAN_AGENT = "55555555-5555-4555-8555-555555555555";

type TableResult = { data: unknown; error: { message: string } | null };

const baseTask = {
  id: TASK,
  project_id: null,
  parent_task_id: null,
  title: "Ship the ledger",
  description_md: "the brief",
  status: "todo",
  priority: "high",
  is_ai_blocker: false,
  assignee_type: "unassigned",
  assignee_id: null,
  repo_id: null,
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
  created_at: "2026-09-01T00:00:00.000Z",
  updated_at: "2026-09-01T00:00:00.000Z",
};

const aiAgent = { id: AI_AGENT, name: "Dev", slug: "dev", kind: "ai", hermes_profile: "dev" };
const humanAgent = {
  id: HUMAN_AGENT,
  name: "Alex",
  slug: "owner",
  kind: "human",
  hermes_profile: null,
};

/** Queue-aware `supabase.from(...)` stand-in: a table's result may be one fixed answer (reused
 * for every call) or an array consumed in call order, since `delegateTask` reads `tasks` once
 * and writes it again. */
function mockSupabase(results: Record<string, TableResult | TableResult[]>) {
  const calls: Record<string, Record<string, unknown>[]> = {};

  const from = vi.fn((table: string) => {
    const record: Record<string, unknown> = {};
    (calls[table] ??= []).push(record);

    const queue = results[table];
    const result: TableResult = Array.isArray(queue)
      ? (queue.shift() ?? { data: null, error: null })
      : (queue ?? { data: null, error: null });

    const builder: Record<string, unknown> = {
      select: (columns?: string) => ((record.select = columns), builder),
      insert: (values: unknown) => ((record.insert = values), builder),
      update: (values: unknown) => ((record.update = values), builder),
      delete: () => ((record.delete = true), builder),
      eq: (column: string, value: unknown) => ((record.eq = [column, value]), builder),
      is: (column: string, value: unknown) => ((record.is = [column, value]), builder),
      maybeSingle: () => Promise.resolve(result),
      then: (resolve: (value: TableResult) => unknown) => Promise.resolve(result).then(resolve),
    };

    return builder;
  });

  createClient.mockResolvedValue({ from });
  return { calls, from };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
  // The bridge reported the card of a task the owner delegated.
  loadCardHistory.mockResolvedValue({
    events: [
      { type: "update", actor: "admin", payload: { delegated_to: AI_AGENT } },
      { type: "update", actor: "atlas", payload: { via: "agent-api", external_ref: "kanban-42" } },
    ],
    agents: [aiAgent],
  });
});

describe("delegateTask", () => {
  it("posts a torrelume-kanban 'create' and claims the task on a 2xx", async () => {
    const { calls } = mockSupabase({
      tasks: [
        { data: baseTask, error: null },
        { data: [{ id: TASK }], error: null },
      ],
      agents: { data: aiAgent, error: null },
      task_events: { data: null, error: null },
    });
    postKanbanAction.mockResolvedValue({ ok: true, status: 200, body: { status: "ignored" } });

    const result = await delegateTask({ taskId: TASK, agentId: AI_AGENT, brief: "custom brief" });

    expect(result).toEqual({ ok: true });

    expect(postKanbanAction).toHaveBeenCalledTimes(1);
    const [payload] = postKanbanAction.mock.calls[0] as [Record<string, unknown>];
    expect(payload).toMatchObject({
      action: "create",
      task_id: TASK,
      title: "Ship the ledger",
      description_md: "custom brief",
      priority: "high",
      project: null,
      assignee_profile: "dev",
      callback: { ingest_url: expect.stringContaining("/api/webhooks/ingest") },
    });

    expect(calls.tasks?.[1]?.update).toEqual({
      assignee_id: AI_AGENT,
      assignee_type: "ai",
      status: "in_progress",
      repo_id: null,
      // a successful hand-off never carries a stale `delegation_error` forward
      metadata: expect.not.objectContaining({ delegation_error: expect.anything() }),
    });
    expect(calls.task_events?.[0]?.insert).toMatchObject({
      type: "update",
      actor: "admin",
      payload: { delegated_to: AI_AGENT },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("rejects delegating to a non-AI agent without calling Hermes", async () => {
    mockSupabase({
      tasks: { data: baseTask, error: null },
      agents: { data: humanAgent, error: null },
    });

    const result = await delegateTask({ taskId: TASK, agentId: HUMAN_AGENT });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_failed");
    expect(postKanbanAction).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("rejects malformed input before touching the database", async () => {
    mockSupabase({});

    const result = await delegateTask({ taskId: "not-a-uuid", agentId: AI_AGENT });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_failed");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller before touching the database", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await delegateTask({ taskId: TASK, agentId: AI_AGENT });

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("records delegation_error in metadata and a comment event on a Hermes failure, leaving the task untouched", async () => {
    const { calls } = mockSupabase({
      tasks: [
        { data: baseTask, error: null },
        { data: null, error: null }, // the metadata patch — no .select(), so no shape to assert on
      ],
      agents: { data: aiAgent, error: null },
      task_events: { data: null, error: null },
    });
    postKanbanAction.mockResolvedValue({
      ok: false,
      code: "http_error",
      status: 502,
      error: "hermes: HTTP 502",
    });

    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await delegateTask({ taskId: TASK, agentId: AI_AGENT });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("internal_error");
      // A pt-PT sentence on screen, Hermes' own text only in the log.
      expect(result.error).toEqual({
        code: "internal_error",
        message:
          "Falha ao delegar: o Hermes recusou o pedido (HTTP 502). Tenta novamente daqui a pouco.",
        details: { code: "http_error" },
      });
      expect(result.error.message).not.toContain("hermes:");
    }
    expect(log).toHaveBeenCalledWith(expect.stringContaining("hermes: HTTP 502"));
    log.mockRestore();

    expect(calls.tasks?.[1]?.update).toMatchObject({
      metadata: {
        delegation_error: {
          action: "create",
          status: 502,
          message: "hermes: HTTP 502",
        },
      },
    });
    // The comment is read on screen too: the cause in words, the HTTP status as a figure.
    expect(calls.task_events?.[0]?.insert).toMatchObject({
      type: "comment",
      actor: "admin",
      payload: { note_md: expect.stringContaining("o Hermes recusou o pedido (HTTP 502).") },
    });
    expect(
      (calls.task_events?.[0]?.insert as { payload: { note_md: string } }).payload.note_md,
    ).not.toContain("hermes:");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("names an unconfigured or silent Hermes in pt-PT", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const [code, error, sentence] of [
      ["unconfigured", "HERMES_WEBHOOK_BASE_URL is not configured", /não está configurada/],
      ["timeout", "hermes: timed out after 10000ms", /não respondeu a tempo/],
      ["network_error", "hermes: fetch failed", /não foi possível contactar o Hermes/],
    ] as const) {
      mockSupabase({
        tasks: [
          { data: baseTask, error: null },
          { data: null, error: null },
        ],
        agents: { data: aiAgent, error: null },
        task_events: { data: null, error: null },
      });
      postKanbanAction.mockResolvedValue({ ok: false, code, error });

      const result = await delegateTask({ taskId: TASK, agentId: AI_AGENT });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.message).toMatch(sentence);
        expect(result.error.message).not.toContain(error);
      }
    }
    log.mockRestore();
  });

  it("answers a database failure inside the hand-off in pt-PT, never PostgREST's text", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mockSupabase({
      tasks: [
        { data: baseTask, error: null },
        // the claim after a 2xx fails at the database
        {
          data: null,
          error: { message: 'new row violates row-level security policy for table "tasks"' },
        },
      ],
      agents: { data: aiAgent, error: null },
      task_events: { data: null, error: null },
    });
    postKanbanAction.mockResolvedValue({ ok: true, status: 200, body: { status: "ignored" } });

    const result = await delegateTask({ taskId: TASK, agentId: AI_AGENT });

    expect(result).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("row-level security"));
    expect(revalidatePath).not.toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("undelegateTask", () => {
  it("cancels the Kanban task and resets the assignee/status locally", async () => {
    const delegatedTask = {
      ...baseTask,
      assignee_id: AI_AGENT,
      assignee_type: "ai",
      status: "in_progress",
      external_ref: "kanban-42",
    };
    const { calls } = mockSupabase({
      tasks: [
        { data: delegatedTask, error: null },
        { data: [{ id: TASK }], error: null },
      ],
      task_events: { data: null, error: null },
    });
    postKanbanAction.mockResolvedValue({ ok: true, status: 200 });

    const result = await undelegateTask(TASK);

    expect(result).toEqual({ ok: true });
    expect(postKanbanAction).toHaveBeenCalledTimes(1);
    const [payload] = postKanbanAction.mock.calls[0] as [Record<string, unknown>];
    expect(payload).toMatchObject({ action: "cancel", task_id: TASK, external_ref: "kanban-42" });

    expect(calls.tasks?.[1]?.update).toEqual({
      assignee_id: null,
      assignee_type: "unassigned",
      status: "todo",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  // A failed cancel still returns the task locally; the comment it leaves is read on screen.
  it("records a failed Hermes cancel as a pt-PT comment and still returns the task", async () => {
    const delegatedTask = { ...baseTask, assignee_id: AI_AGENT, external_ref: "kanban-42" };
    const { calls } = mockSupabase({
      tasks: [
        { data: delegatedTask, error: null },
        { data: [{ id: TASK }], error: null },
      ],
      task_events: { data: null, error: null },
    });
    postKanbanAction.mockResolvedValue({ ok: false, code: "timeout", error: "hermes: timed out" });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await undelegateTask(TASK);

    expect(result).toEqual({ ok: true });
    const note = (calls.task_events?.[0]?.insert as { payload: { note_md: string } }).payload
      .note_md;
    expect(note).toBe(
      "Aviso: o cancelamento no Hermes falhou (o Hermes não respondeu a tempo); tarefa devolvida localmente.",
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining("hermes: timed out"));
    log.mockRestore();
  });

  it("never cancels a card that an ingest key wrote on the task it created", async () => {
    const task = { ...baseTask, assignee_id: AI_AGENT, source: "n8n", external_ref: "kanban-42" };
    const { calls } = mockSupabase({
      tasks: [
        { data: task, error: null },
        { data: [{ id: TASK }], error: null },
      ],
      task_events: { data: null, error: null },
    });
    loadCardHistory.mockResolvedValue({
      events: [
        { type: "update", actor: "admin", payload: { delegated_to: AI_AGENT } },
        { type: "created", actor: "n8n", payload: { via: "ingest", external_ref: "kanban-42" } },
      ],
      agents: [aiAgent],
    });

    expect(await undelegateTask(TASK)).toEqual({ ok: true });
    expect(postKanbanAction).not.toHaveBeenCalled();
    expect(calls.tasks?.[1]?.update).toMatchObject({ assignee_id: null, status: "todo" });
  });

  it("skips the Hermes call when the task was never linked to a Kanban task", async () => {
    const { calls } = mockSupabase({
      tasks: [
        { data: baseTask, error: null }, // external_ref: null
        { data: [{ id: TASK }], error: null },
      ],
      task_events: { data: null, error: null },
    });

    const result = await undelegateTask(TASK);

    expect(result).toEqual({ ok: true });
    expect(postKanbanAction).not.toHaveBeenCalled();
    expect(calls.tasks?.[1]?.update).toEqual({
      assignee_id: null,
      assignee_type: "unassigned",
      status: "todo",
    });
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await undelegateTask(TASK);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
    expect(createClient).not.toHaveBeenCalled();
  });
});
