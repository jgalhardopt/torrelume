/**
 * ADR-0009 — the shared delegation, exercised directly rather than only
 * through `src/actions/delegate.test.ts`.
 *
 * Same mocking style as that file (a queue-aware `supabase.from(...)` stand-in plus
 * a mocked `postKanbanAction`), because the point of these tests is what the Agent
 * API door adds over the UI one: its own `task_events.actor`, its own `payload.via`
 * and the `torrelume:<task_id>` reference the `202` carries.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const postKanbanAction = vi.fn();

vi.mock("@/lib/hermes/client", () => ({ postKanbanAction }));

const { delegateToHermes, kanbanIdempotencyKey } = await import("./delegate-core");

const TASK = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const PROJECT = "44444444-4444-4444-8444-444444444444";

type TableResult = { data: unknown; error: { message: string } | null };

const task = {
  id: TASK,
  title: "Ship the ledger",
  description_md: "the brief",
  priority: "high" as const,
  deadline_at: null,
  project_id: null,
  repo_id: null,
  metadata: {},
  external_ref: null,
  edited_by: null,
};

const REPO = "55555555-5555-4555-8555-555555555555";
const repoRow = {
  repo_url: "https://github.com/example-owner/studio-app",
  repo_name: "example-owner/studio-app",
  project_id: PROJECT,
};

const agent = { id: AGENT, name: "Dev", slug: "dev", hermes_profile: "dev" };

/** Queue-aware `supabase.from(...)`: `tasks` is read once and written once. */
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
      eq: (column: string, value: unknown) => ((record.eq = [column, value]), builder),
      maybeSingle: () => Promise.resolve(result),
      then: (resolve: (value: TableResult) => unknown) => Promise.resolve(result).then(resolve),
    };

    return builder;
  });

  return { calls, client: { from } as never };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("delegateToHermes", () => {
  it("hands nothing over while a colleague's words are in the task, whatever the instructions", async () => {
    for (const brief of [undefined, "the owner's own instructions"]) {
      const { calls, client } = mockSupabase({});
      const outcome = await delegateToHermes(client, {
        task: { ...task, edited_by: "99999999-9999-4999-8999-999999999999" },
        agent,
        actor: "atlas",
        brief,
      });
      expect(outcome).toMatchObject({ ok: false, kind: "validation" });
      expect(postKanbanAction).not.toHaveBeenCalled();
      expect(calls).toEqual({});
    }
  });

  it("claims the task and returns the Kanban idempotency key", async () => {
    const { calls, client } = mockSupabase({
      tasks: [{ data: [{ id: TASK }], error: null }],
      task_events: { data: null, error: null },
    });
    postKanbanAction.mockResolvedValue({ ok: true, status: 200 });

    const outcome = await delegateToHermes(client, {
      task,
      agent,
      actor: "atlas",
      via: "agent-api",
      brief: "faz isto",
    });

    expect(outcome).toEqual({ ok: true, external_ref: `torrelume:${TASK}` });
    expect(kanbanIdempotencyKey(TASK)).toBe(`torrelume:${TASK}`);

    const [payload] = postKanbanAction.mock.calls[0] as [Record<string, unknown>];
    expect(payload).toMatchObject({
      action: "create",
      task_id: TASK,
      description_md: "faz isto",
      assignee_profile: "dev",
      max_runtime: "2h",
      skills: ["torrelume"],
      external_ref: null,
      callback: { ingest_url: expect.stringContaining("/api/webhooks/ingest") },
    });

    expect(calls.tasks?.[0]?.update).toEqual({
      assignee_id: AGENT,
      assignee_type: "ai",
      status: "in_progress",
      repo_id: null,
      metadata: task.metadata,
    });
    // The Agent API door writes its own actor and `via`, the UI's stays `delegate`.
    expect(calls.task_events?.[0]?.insert).toMatchObject({
      type: "update",
      actor: "atlas",
      payload: { via: "agent-api", delegated_to: AGENT, card: null, assignee_profile: "dev" },
    });
  });

  it("a successful retry drops the delegation_error left by an earlier refusal", async () => {
    const { calls, client } = mockSupabase({
      tasks: [{ data: [{ id: TASK }], error: null }],
      task_events: { data: null, error: null },
    });
    postKanbanAction.mockResolvedValue({ ok: true, status: 200 });

    const stale = {
      ...task,
      metadata: {
        keep: "me",
        delegation_error: {
          at: "2026-09-17T15:37:09Z",
          action: "create",
          status: 401,
          message: "hermes: HTTP 401",
        },
      },
    };
    const outcome = await delegateToHermes(client, {
      task: stale,
      agent,
      actor: "atlas",
      via: "agent-api",
      brief: "faz isto",
    });

    expect(outcome.ok).toBe(true);
    expect(calls.tasks?.[0]?.update).toMatchObject({
      status: "in_progress",
      metadata: { keep: "me" },
    });
    expect(
      (calls.tasks?.[0]?.update as { metadata: Record<string, unknown> }).metadata,
    ).not.toHaveProperty("delegation_error");
  });

  it("sends the project context when the task is filed", async () => {
    const { client } = mockSupabase({
      projects: {
        data: { slug: "torrelume", name: "torrelume", context_md: "o canvas", goals_md: "M2" },
        error: null,
      },
      tasks: [{ data: [{ id: TASK }], error: null }],
      task_events: { data: null, error: null },
    });
    postKanbanAction.mockResolvedValue({ ok: true, status: 200 });

    await delegateToHermes(client, {
      task: { ...task, project_id: PROJECT },
      agent,
      actor: "admin",
    });

    const [payload] = postKanbanAction.mock.calls[0] as [Record<string, unknown>];
    expect(payload).toMatchObject({ project: { slug: "torrelume", goals_md: "M2" } });
  });

  it("records delegation_error and a comment event when Hermes refuses", async () => {
    const { calls, client } = mockSupabase({
      tasks: [{ data: null, error: null }],
      task_events: { data: null, error: null },
    });
    postKanbanAction.mockResolvedValue({
      ok: false,
      code: "http_error",
      status: 502,
      error: "hermes: HTTP 502",
    });

    const outcome = await delegateToHermes(client, {
      task,
      agent,
      actor: "atlas",
      via: "agent-api",
    });

    expect(outcome).toMatchObject({ ok: false, kind: "hermes", code: "http_error", status: 502 });
    expect(calls.tasks?.[0]?.update).toMatchObject({
      metadata: {
        delegation_error: { action: "create", status: 502, message: "hermes: HTTP 502" },
      },
    });
    expect(calls.task_events?.[0]?.insert).toMatchObject({
      type: "comment",
      actor: "atlas",
      payload: { via: "agent-api", agent_id: AGENT, code: "http_error", card: null },
    });
  });

  it("reports a task that vanished between the POST and the claim", async () => {
    const { client } = mockSupabase({ tasks: [{ data: [], error: null }] });
    postKanbanAction.mockResolvedValue({ ok: true, status: 200 });

    const outcome = await delegateToHermes(client, { task, agent, actor: "atlas" });

    expect(outcome).toMatchObject({ ok: false, kind: "not_found" });
  });

  it("sends the pinned repo and persists the pin", async () => {
    const { calls, client } = mockSupabase({
      projects: {
        data: { slug: "studio", name: "Studio", context_md: "", goals_md: "" },
        error: null,
      },
      project_repos: { data: repoRow, error: null },
      tasks: [{ data: [{ id: TASK }], error: null }],
      task_events: { data: null, error: null },
    });
    postKanbanAction.mockResolvedValue({ ok: true, status: 200 });

    const outcome = await delegateToHermes(client, {
      task: { ...task, project_id: PROJECT, repo_id: REPO },
      agent,
      actor: "admin",
    });

    expect(outcome.ok).toBe(true);
    const [payload] = postKanbanAction.mock.calls[0] as [Record<string, unknown>];
    expect(payload).toMatchObject({
      repo: {
        url: "https://github.com/example-owner/studio-app",
        name: "example-owner/studio-app",
      },
    });
    expect(calls.tasks?.[0]?.update).toMatchObject({ repo_id: REPO });
    expect(calls.task_events?.[0]?.insert).toMatchObject({
      payload: { repo: "example-owner/studio-app" },
    });
  });

  it("defaults to no repo when the task has none", async () => {
    const { client } = mockSupabase({
      tasks: [{ data: [{ id: TASK }], error: null }],
      task_events: { data: null, error: null },
    });
    postKanbanAction.mockResolvedValue({ ok: true, status: 200 });

    await delegateToHermes(client, { task, agent, actor: "admin" });

    const [payload] = postKanbanAction.mock.calls[0] as [Record<string, unknown>];
    expect(payload).toMatchObject({ repo: null });
  });

  it("refuses a repo that belongs to another project", async () => {
    const { client } = mockSupabase({
      projects: {
        data: { slug: "torrelume", name: "torrelume", context_md: "", goals_md: "" },
        error: null,
      },
      project_repos: {
        data: { ...repoRow, project_id: "99999999-9999-4999-8999-999999999999" },
        error: null,
      },
    });
    postKanbanAction.mockResolvedValue({ ok: true, status: 200 });

    const outcome = await delegateToHermes(client, {
      task: { ...task, project_id: PROJECT, repo_id: REPO },
      agent,
      actor: "admin",
    });

    expect(outcome).toMatchObject({ ok: false, kind: "validation" });
    expect(postKanbanAction).not.toHaveBeenCalled();
  });

  it("an explicit null overrides the task's pin", async () => {
    const { calls, client } = mockSupabase({
      projects: {
        data: { slug: "torrelume", name: "torrelume", context_md: "", goals_md: "" },
        error: null,
      },
      tasks: [{ data: [{ id: TASK }], error: null }],
      task_events: { data: null, error: null },
    });
    postKanbanAction.mockResolvedValue({ ok: true, status: 200 });

    await delegateToHermes(client, {
      task: { ...task, project_id: PROJECT, repo_id: REPO },
      agent,
      actor: "admin",
      repoId: null,
    });

    const [payload] = postKanbanAction.mock.calls[0] as [Record<string, unknown>];
    expect(payload).toMatchObject({ repo: null });
    expect(calls.tasks?.[0]?.update).toMatchObject({ repo_id: null });
  });
});
