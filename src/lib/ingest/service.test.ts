/**
 * @vitest-environment node
 *
 * `handleIngest` against the in-memory repository (docs/02 §2).
 */
import { describe, expect, it } from "vitest";

import type { ApiKeyRecord } from "@/lib/auth/api-keys";
import { KEY_INTERRUPTIONS, createKeyThrottle } from "@/lib/auth/key-throttle";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";

import { createMemoryIngestRepository, type MemoryIngestRepository } from "./memory-repository";
import { handleIngest, type IngestDeps } from "./service";
import type { AgentRef, ProjectRef } from "./repository";

const KEY = generateApiKey();
const KEY_HASH = hashApiKey(KEY);
const NOW = new Date("2026-09-16T10:00:00.000Z");

const PROJECT: ProjectRef = { id: "11111111-1111-4111-8111-111111111111", slug: "torrelume" };
const AI_AGENT: AgentRef = {
  id: "22222222-2222-4222-8222-222222222222",
  slug: "dev",
  kind: "ai",
  hermes_profile: "dev",
};
const HUMAN_AGENT: AgentRef = {
  id: "33333333-3333-4333-8333-333333333333",
  slug: "owner",
  kind: "human",
  hermes_profile: null,
};

function apiKey(overrides: Partial<ApiKeyRecord> = {}): ApiKeyRecord {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    name: "n8n",
    scopes: ["ingest"],
    revoked_at: null,
    suspended_at: null,
    agent_id: null,
    ...overrides,
  };
}

interface Harness {
  deps: IngestDeps;
  repo: MemoryIngestRepository;
}

function harness(
  options: {
    record?: ApiKeyRecord | null;
    seed?: Parameters<typeof createMemoryIngestRepository>[0];
  } = {},
): Harness {
  const repo = createMemoryIngestRepository(
    options.seed ?? { projects: [PROJECT], agents: [AI_AGENT, HUMAN_AGENT] },
  );
  const record = options.record === undefined ? apiKey() : options.record;
  return {
    repo,
    deps: {
      repo,
      now: () => NOW,
      lookupApiKey: (hash) => (record !== null && hash === KEY_HASH ? record : null),
    },
  };
}

function post(body: unknown, init: { auth?: string | null; raw?: string } = {}): Request {
  const headers = new Headers({ "content-type": "application/json" });
  const auth = init.auth === undefined ? `Bearer ${KEY}` : init.auth;
  if (auth !== null) headers.set("authorization", auth);
  return new Request("http://localhost/api/webhooks/ingest", {
    method: "POST",
    headers,
    body: init.raw ?? JSON.stringify(body),
  });
}

function createBody(overrides: Record<string, unknown> = {}) {
  return {
    type: "task.create",
    task: { title: "Ship the ingest route", project: "torrelume", ...overrides },
  };
}

/** Narrow the response union in a test without casting at every call site. */
function taskId(body: unknown): string {
  return (body as { task_id: string }).task_id;
}
function errorCode(body: unknown): string {
  return (body as { error: { code: string } }).error.code;
}

/* -------------------------------------------------------------------------- */

describe("auth (docs/02 §1.2)", () => {
  it("rejects a missing Authorization header with 401", async () => {
    const { deps } = harness();
    const result = await handleIngest(deps, post(createBody(), { auth: null }));
    expect(result.status).toBe(401);
    expect(errorCode(result.body)).toBe("unauthorized");
  });

  it("rejects a malformed key with 401", async () => {
    const { deps } = harness();
    const result = await handleIngest(deps, post(createBody(), { auth: "Bearer nope" }));
    expect(result.status).toBe(401);
  });

  it("rejects an unknown key with 401", async () => {
    const { deps } = harness({ record: null });
    const result = await handleIngest(deps, post(createBody()));
    expect(result.status).toBe(401);
  });

  it("rejects a revoked key with 401", async () => {
    const { deps } = harness({ record: apiKey({ revoked_at: "2026-09-01T00:00:00.000Z" }) });
    const result = await handleIngest(deps, post(createBody()));
    expect(result.status).toBe(401);
  });

  // "Parar tudo" suspends every live global key, the ingest keys included.
  it("rejects a key suspended by the kill switch with 401 and writes nothing", async () => {
    const { deps, repo } = harness({
      record: apiKey({ suspended_at: "2026-11-10T21:00:00.000Z" }),
    });
    const result = await handleIngest(deps, post(createBody()));
    expect(result.status).toBe(401);
    expect(errorCode(result.body)).toBe("unauthorized");
    expect(repo.state.tasks).toHaveLength(0);
  });

  it("rejects a key without the ingest scope with 403", async () => {
    const { deps, repo } = harness({ record: apiKey({ scopes: ["agent:read"] }) });
    const result = await handleIngest(deps, post(createBody()));
    expect(result.status).toBe(403);
    expect(errorCode(result.body)).toBe("forbidden");
    expect(repo.state.tasks).toHaveLength(0);
  });

  it("bumps last_used_at for a verified key", async () => {
    const { deps, repo } = harness();
    await handleIngest(deps, post(createBody()));
    expect(repo.state.touchedKeys).toEqual([{ id: apiKey().id, at: NOW.toISOString() }]);
  });
});

describe("body handling", () => {
  it("returns 413 when Content-Length exceeds 64 KB, without reading the body", async () => {
    const { deps } = harness();
    let read = false;
    const request = {
      headers: new Headers({ authorization: `Bearer ${KEY}`, "content-length": "999999" }),
      text: async () => {
        read = true;
        return "{}";
      },
    } as unknown as Request;

    const result = await handleIngest(deps, request);
    expect(result.status).toBe(413);
    expect(errorCode(result.body)).toBe("payload_too_large");
    expect(read).toBe(false);
  });

  it("returns 413 for a body over 64 KB", async () => {
    const { deps } = harness();
    const raw = JSON.stringify(createBody({ description_md: "x".repeat(70_000) }));
    const result = await handleIngest(deps, post(null, { raw }));
    expect(result.status).toBe(413);
  });

  it("returns 400 for malformed JSON", async () => {
    const { deps } = harness();
    const result = await handleIngest(deps, post(null, { raw: "{not json" }));
    expect(result.status).toBe(400);
    expect(errorCode(result.body)).toBe("invalid_request");
  });

  it("returns 422 with flattened issues for an invalid envelope", async () => {
    const { deps } = harness();
    const result = await handleIngest(deps, post({ type: "task.create", task: { title: "" } }));
    expect(result.status).toBe(422);
    expect(errorCode(result.body)).toBe("validation_failed");
    expect(result.body).toMatchObject({ error: { details: { fieldErrors: expect.anything() } } });
  });

  it("returns 422 for an unknown envelope type", async () => {
    const { deps } = harness();
    const result = await handleIngest(deps, post({ type: "task.destroy" }));
    expect(result.status).toBe(422);
  });
});

describe("task.create", () => {
  it("creates a task in the named project and writes a created event", async () => {
    const { deps, repo } = harness();
    const result = await handleIngest(
      deps,
      post(
        createBody({
          description_md: "body",
          priority: "urgent",
          is_ai_blocker: true,
          assignee: "dev",
          external_ref: "kanban-7",
          deadline_at: "2026-09-20T12:00:00.000Z",
          metadata: { board: "torrelume" },
        }),
      ),
    );

    expect(result.status).toBe(201);
    const task = repo.state.tasks[0];
    expect(task).toMatchObject({
      id: taskId(result.body),
      project_id: PROJECT.id,
      status: "todo",
      priority: "urgent",
      is_ai_blocker: true,
      assignee_type: "ai",
      assignee_id: AI_AGENT.id,
      origin: "webhook",
      source: "n8n",
      external_ref: "kanban-7",
      deadline_at: "2026-09-20T12:00:00.000Z",
      metadata: { board: "torrelume" },
    });

    expect(repo.state.events).toHaveLength(1);
    expect(repo.state.events[0]).toMatchObject({ type: "created", actor: "n8n" });
    expect(result.log).toMatchObject({ route: "ingest", status: 201, type: "task.create" });
  });

  it("puts a task with no project in the inbox", async () => {
    const { deps, repo } = harness();
    const result = await handleIngest(
      deps,
      post({ type: "task.create", task: { title: "loose" } }),
    );
    expect(result.status).toBe(201);
    expect(repo.state.tasks[0]).toMatchObject({ project_id: null, status: "inbox" });
  });

  it("accepts a project uuid as well as a slug", async () => {
    const { deps, repo } = harness();
    await handleIngest(deps, post(createBody({ project: PROJECT.id })));
    expect(repo.state.tasks[0]?.project_id).toBe(PROJECT.id);
  });

  it("returns 404 for an unknown project", async () => {
    const { deps, repo } = harness();
    const result = await handleIngest(deps, post(createBody({ project: "ghost" })));
    expect(result.status).toBe(404);
    expect(errorCode(result.body)).toBe("not_found");
    expect(repo.state.tasks).toHaveLength(0);
  });

  it("returns 404 for an unknown assignee", async () => {
    const { deps } = harness();
    const result = await handleIngest(deps, post(createBody({ assignee: "ghost" })));
    expect(result.status).toBe(404);
  });

  it("maps a human agent to assignee_type human", async () => {
    const { deps, repo } = harness();
    await handleIngest(deps, post(createBody({ assignee: "owner" })));
    expect(repo.state.tasks[0]).toMatchObject({
      assignee_type: "human",
      assignee_id: HUMAN_AGENT.id,
    });
  });

  it("inherits the project of a parent task when none is given", async () => {
    const { deps, repo } = harness();
    const parent = await handleIngest(deps, post(createBody()));
    const child = await handleIngest(
      deps,
      post({ type: "task.create", task: { title: "sub", parent_task_id: taskId(parent.body) } }),
    );

    expect(child.status).toBe(201);
    expect(repo.state.tasks[1]).toMatchObject({
      parent_task_id: taskId(parent.body),
      project_id: PROJECT.id,
      status: "todo",
    });
  });

  it("returns 404 for an unknown parent task", async () => {
    const { deps } = harness();
    const result = await handleIngest(
      deps,
      post(createBody({ parent_task_id: "99999999-9999-4999-8999-999999999999" })),
    );
    expect(result.status).toBe(404);
  });
});

describe("idempotency (docs/02 header)", () => {
  const body = { ...createBody(), idempotency_key: "replay-key-0001" };

  it("replays an identical body as 200 without a second task or event", async () => {
    const { deps, repo } = harness();
    const first = await handleIngest(deps, post(body));
    const second = await handleIngest(deps, post(body));

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ task_id: taskId(first.body), replayed: true });
    expect(repo.state.tasks).toHaveLength(1);
    expect(repo.state.events).toHaveLength(1);
    expect(second.log.replayed).toBe(true);
  });

  it("returns 409 when the same key arrives with a different body", async () => {
    const { deps, repo } = harness();
    await handleIngest(deps, post(body));
    const result = await handleIngest(
      deps,
      post({ ...body, task: { ...body.task, title: "different" } }),
    );

    expect(result.status).toBe(409);
    expect(errorCode(result.body)).toBe("conflict");
    expect(repo.state.tasks).toHaveLength(1);
  });

  it("turns a racing unique violation into the same replay answer", async () => {
    const { deps, repo } = harness();
    const first = await handleIngest(deps, post(body));
    repo.failNextInsertWithConflict();
    const second = await handleIngest(deps, post(body));

    expect(second.status).toBe(200);
    expect(taskId(second.body)).toBe(taskId(first.body));
  });
});

describe("task.update", () => {
  async function seeded() {
    const h = harness();
    const created = await handleIngest(h.deps, post(createBody({ external_ref: "kanban-7" })));
    return { ...h, id: taskId(created.body) };
  }

  it("applies the patch by task_id and records an update event", async () => {
    const { deps: d, repo, id } = await seeded();
    const result = await handleIngest(
      d,
      post({
        type: "task.update",
        task_id: id,
        patch: {
          status: "in_progress",
          priority: "high",
          result_md: "done-ish",
          deadline_at: null,
        },
      }),
    );

    expect(result.status).toBe(200);
    expect(taskId(result.body)).toBe(id);
    expect(repo.state.tasks[0]).toMatchObject({
      status: "in_progress",
      priority: "high",
      result_md: "done-ish",
      deadline_at: null,
    });
    const update = repo.state.events.find((event) => event.type === "update");
    expect(update).toMatchObject({ actor: "n8n" });
  });

  it("resolves the task by external_ref and appends a comment for a progress note", async () => {
    const { deps: d, repo } = await seeded();
    const result = await handleIngest(
      d,
      post({
        type: "task.update",
        external_ref: "kanban-7",
        patch: { progress_note_md: "halfway" },
      }),
    );

    expect(result.status).toBe(200);
    const comment = repo.state.events.find((event) => event.type === "comment");
    expect(comment?.payload).toMatchObject({ note_md: "halfway" });
  });

  it("returns 400 when neither task_id nor external_ref is given", async () => {
    const { deps: d } = await seeded();
    const result = await handleIngest(d, post({ type: "task.update", patch: { status: "done" } }));
    expect(result.status).toBe(400);
    expect(errorCode(result.body)).toBe("invalid_request");
  });

  it("returns 404 for an unknown task", async () => {
    const { deps: d } = await seeded();
    const result = await handleIngest(
      d,
      post({
        type: "task.update",
        task_id: "99999999-9999-4999-8999-999999999999",
        patch: { status: "done" },
      }),
    );
    expect(result.status).toBe(404);
  });

  it("rejects the internal inbox status", async () => {
    const { deps: d, id } = await seeded();
    const result = await handleIngest(
      d,
      post({ type: "task.update", task_id: id, patch: { status: "inbox" } }),
    );
    expect(result.status).toBe(422);
  });

  it("replays a retried update under the same key without applying it twice", async () => {
    const { deps: d, repo, id } = await seeded();
    const envelope = {
      type: "task.update",
      task_id: id,
      idempotency_key: "update-key-0001",
      patch: { status: "in_progress" },
    };

    const first = await handleIngest(d, post(envelope));
    const second = await handleIngest(d, post(envelope));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ task_id: id, replayed: true });
    expect(repo.state.events.filter((event) => event.type === "update")).toHaveLength(1);
  });

  it("409s the same update key with a different patch", async () => {
    const { deps: d, id } = await seeded();
    await handleIngest(
      d,
      post({
        type: "task.update",
        task_id: id,
        idempotency_key: "update-key-0002",
        patch: { status: "in_progress" },
      }),
    );

    const result = await handleIngest(
      d,
      post({
        type: "task.update",
        task_id: id,
        idempotency_key: "update-key-0002",
        patch: { status: "done" },
      }),
    );

    expect(result.status).toBe(409);
  });
});

describe("note", () => {
  it("writes a comment event and returns 200", async () => {
    const { deps, repo } = harness();
    const created = await handleIngest(deps, post(createBody({ external_ref: "kanban-9" })));
    const result = await handleIngest(
      deps,
      post({ type: "note", external_ref: "kanban-9", note_md: "fyi" }),
    );

    expect(result.status).toBe(200);
    expect(taskId(result.body)).toBe(taskId(created.body));
    expect(repo.state.events.at(-1)).toMatchObject({
      type: "comment",
      actor: "n8n",
      payload: { note_md: "fyi" },
    });
  });

  it("returns 404 for an unknown external_ref", async () => {
    const { deps } = harness();
    const result = await handleIngest(
      deps,
      post({ type: "note", external_ref: "x", note_md: "y" }),
    );
    expect(result.status).toBe(404);
  });

  it("returns 400 with no target", async () => {
    const { deps } = harness();
    const result = await handleIngest(deps, post({ type: "note", note_md: "y" }));
    expect(result.status).toBe(400);
  });

  it("replays a retried note under the same key without a second comment", async () => {
    const { deps, repo } = harness();
    await handleIngest(deps, post(createBody({ external_ref: "kanban-9" })));
    const envelope = {
      type: "note",
      external_ref: "kanban-9",
      idempotency_key: "note-key-0001",
      note_md: "fyi",
    };

    const first = await handleIngest(deps, post(envelope));
    const second = await handleIngest(deps, post(envelope));

    expect(first.status).toBe(200);
    expect(second.body).toEqual({ task_id: taskId(first.body), replayed: true });
    expect(repo.state.events.filter((event) => event.type === "comment")).toHaveLength(1);
  });
});

describe("approval.request", () => {
  it("creates a HITL task under the blocked task plus an approvals row", async () => {
    const { deps, repo } = harness();
    const blocked = await handleIngest(deps, post(createBody({ external_ref: "kanban-11" })));
    const result = await handleIngest(
      deps,
      post({
        type: "approval.request",
        external_ref: "kanban-11",
        question: "Ship to prod?",
        options: ["ship", "hold"],
        context_md: "tests are green",
        priority: "urgent",
      }),
    );

    expect(result.status).toBe(201);
    const body = result.body as { task_id: string; approval_id: string };
    expect(body.approval_id).toBeTruthy();

    const hitl = repo.state.tasks.find((task) => task.id === body.task_id);
    expect(hitl).toMatchObject({
      title: "Ship to prod?",
      description_md: "tests are green",
      is_ai_blocker: true,
      priority: "urgent",
      assignee_type: "admin",
      project_id: PROJECT.id,
      parent_task_id: taskId(blocked.body),
      status: "todo",
    });
    expect(repo.state.approvals[0]).toMatchObject({
      task_id: body.task_id,
      question: "Ship to prod?",
      options: ["ship", "hold"],
    });

    // The blocked task gets a comment pointing at the approval and the HITL task.
    const comment = repo.state.events.find(
      (event) => event.task_id === taskId(blocked.body) && event.type === "comment",
    );
    expect(comment?.payload).toMatchObject({
      approval_id: body.approval_id,
      hitl_task_id: body.task_id,
    });
  });

  it("the created receipt carries the approval_id (atomic path)", async () => {
    const { deps, repo } = harness();
    const result = await handleIngest(deps, post({ type: "approval.request", question: "Ship?" }));
    const body = result.body as { task_id: string; approval_id: string };

    const created = repo.state.events.find(
      (event) => event.task_id === body.task_id && event.type === "created",
    );
    expect(created?.payload).toMatchObject({ approval_id: body.approval_id });
  });

  it("turns a racing unique violation into the same replay", async () => {
    const { deps, repo } = harness();
    const envelope = {
      type: "approval.request",
      question: "Race?",
      idempotency_key: "approval-race-01",
    };
    const first = await handleIngest(deps, post(envelope));
    repo.failNextInsertWithConflict();
    const second = await handleIngest(deps, post(envelope));

    expect(second.status).toBe(200);
    expect(second.body).toEqual({
      task_id: taskId(first.body),
      approval_id: (first.body as { approval_id: string }).approval_id,
      replayed: true,
    });
  });

  it("lands in the inbox with default options when no task is referenced", async () => {
    const { deps, repo } = harness();
    const result = await handleIngest(
      deps,
      post({ type: "approval.request", question: "Budget ok?" }),
    );

    expect(result.status).toBe(201);
    expect(repo.state.tasks[0]).toMatchObject({
      project_id: null,
      parent_task_id: null,
      status: "inbox",
      priority: "high",
      is_ai_blocker: true,
    });
    expect(repo.state.approvals[0]?.options).toEqual(["approve", "reject"]);
  });

  it("returns 404 when the referenced task does not exist", async () => {
    const { deps } = harness();
    const result = await handleIngest(
      deps,
      post({ type: "approval.request", external_ref: "nope", question: "?" }),
    );
    expect(result.status).toBe(404);
  });

  it("replays with the same approval_id", async () => {
    const { deps, repo } = harness();
    const body = {
      type: "approval.request",
      idempotency_key: "approval-key-01",
      question: "Ship to prod?",
    };
    const first = await handleIngest(deps, post(body));
    const second = await handleIngest(deps, post(body));

    expect(second.status).toBe(200);
    expect(second.body).toEqual({
      task_id: taskId(first.body),
      approval_id: (first.body as { approval_id: string }).approval_id,
      replayed: true,
    });
    expect(repo.state.approvals).toHaveLength(1);
  });

  it("truncates a very long question into the task title", async () => {
    const { deps, repo } = harness();
    await handleIngest(deps, post({ type: "approval.request", question: "q".repeat(500) }));
    expect(repo.state.tasks[0]?.title).toHaveLength(200);
  });
});

/* -------------------------------------------------------------------------- */

describe("whose task a key may touch (docs/02 §1.2)", () => {
  const THEIRS = "66666666-6666-4666-8666-666666666661";
  const ASSIGNED = "66666666-6666-4666-8666-666666666662";

  /** One task another key created, one the owner delegated to the agent `dev`. */
  function withTasks(record: Partial<ApiKeyRecord>) {
    return harness({
      record: apiKey(record),
      seed: {
        projects: [PROJECT],
        agents: [AI_AGENT, HUMAN_AGENT],
        tasks: [
          { id: THEIRS, source: "make", external_ref: "card-a", project_id: PROJECT.id },
          { id: ASSIGNED, assignee_id: AI_AGENT.id, assignee_type: "ai", external_ref: "card-b" },
        ],
      },
    });
  }
  const update = (task_id: string) => ({ type: "task.update", task_id, patch: { status: "done" } });
  const note = (task_id: string) => ({ type: "note", task_id, note_md: "olá" });
  const ask = (task_id: string) => ({ type: "approval.request", task_id, question: "Avanço?" });

  it.each([
    ["update", update(THEIRS)],
    ["note", note(THEIRS)],
    ["approval", ask(THEIRS)],
    ["update by external_ref", { type: "task.update", external_ref: "card-a", patch: {} }],
    ["claim of its card", createBody({ external_ref: "card-a" })],
  ])("403s on another key's task and writes nothing: %s", async (_label, body) => {
    const { deps, repo } = withTasks({ name: "n8n" });
    const result = await handleIngest(deps, post(body));
    expect(result.status).toBe(403);
    expect(result.body).toMatchObject({
      error: { details: { reason: "not_task_owner", required: "tasks:any" } },
    });
    expect(repo.state.tasks).toHaveLength(2);
    expect(repo.state.tasks[0]?.status).toBe("todo");
    expect(repo.state.events).toHaveLength(0);
    expect(repo.state.approvals).toHaveLength(0);
  });

  it.each([
    ["by the key's agent", { name: "worker 1", agent_id: AI_AGENT.id }],
    ["by the hermes:<profile> name", { name: "hermes:dev" }],
  ])("a worker reports on, asks about and closes the task it was given: %s", async (_l, record) => {
    const { deps, repo } = withTasks(record);
    for (const body of [note(ASSIGNED), ask(ASSIGNED), update(ASSIGNED)]) {
      expect((await handleIngest(deps, post(body))).status).toBeLessThan(300);
    }
    expect(repo.state.approvals[0]).toMatchObject({
      requested_by_key_id: apiKey().id,
      requested_by_agent_id: AI_AGENT.id,
    });
    expect((await handleIngest(deps, post(update(THEIRS)))).status).toBe(403);
  });

  it("a status sync with tasks:any moves any task by its card id", async () => {
    const { deps, repo } = withTasks({ name: "sync", scopes: ["ingest", "tasks:any"] });
    const sync = { type: "task.update", external_ref: "card-a", patch: { status: "review" } };
    expect((await handleIngest(deps, post(sync))).status).toBe(200);
    expect(repo.state.tasks[0]?.status).toBe("review");
  });

  it("agent:act may update and comment anywhere, but not ask on another worker's task", async () => {
    const { deps } = withTasks({ name: "atlas", scopes: ["ingest", "agent:act"] });
    expect((await handleIngest(deps, post(update(THEIRS)))).status).toBe(200);
    expect((await handleIngest(deps, post(note(THEIRS)))).status).toBe(200);
    expect((await handleIngest(deps, post(ask(THEIRS)))).status).toBe(403);
  });

  it("an answer can only resume the blocked task's own card", async () => {
    const { deps, repo } = withTasks({ name: "hermes:dev" });
    // Its own task, with somebody else's card named next to it.
    const asked = await handleIngest(deps, post({ ...ask(ASSIGNED), external_ref: "card-a" }));
    expect(asked.status).toBe(201);
    const question = repo.state.tasks.find((task) => task.id === taskId(asked.body));
    expect(question).toMatchObject({ external_ref: null, parent_task_id: ASSIGNED });
  });
});

describe("limits per key (docs/02 §1.5)", () => {
  it("caps urgent tasks, HITL tasks and approval requests together, and nothing else", async () => {
    const h = harness();
    const deps = { ...h.deps, throttle: createKeyThrottle(() => NOW.getTime()) };
    const loud = [
      createBody({ priority: "urgent" }),
      createBody({ is_ai_blocker: true }),
      { type: "approval.request", question: "Avanço?" },
    ];
    for (let i = 0; i < KEY_INTERRUPTIONS.limit; i++) {
      expect((await handleIngest(deps, post(loud[i % 3]))).status).toBe(201);
    }
    for (const body of loud) {
      const refused = await handleIngest(deps, post(body));
      expect(refused.status).toBe(429);
      expect(Number(refused.headers?.["retry-after"])).toBeGreaterThan(0);
    }
    const quiet = await handleIngest(deps, post(createBody({ priority: "high" })));
    expect(quiet.status).toBe(201);
    // Raising an existing task to urgent is the same interruption.
    const raise = {
      type: "task.update",
      task_id: taskId(quiet.body),
      patch: { priority: "urgent" },
    };
    expect((await handleIngest(deps, post(raise))).status).toBe(429);
    expect(h.repo.state.tasks).toHaveLength(KEY_INTERRUPTIONS.limit + 1);
  });

  it("does not charge a replay", async () => {
    const h = harness();
    const deps = { ...h.deps, throttle: createKeyThrottle(() => NOW.getTime()) };
    const body = { ...createBody({ priority: "urgent" }), idempotency_key: "same-key-1" };
    for (let i = 0; i < KEY_INTERRUPTIONS.limit + 5; i++) {
      expect((await handleIngest(deps, post(body))).status).toBeLessThan(300);
    }
  });

  it("answers a storage failure with a fixed text, not the database's words", async () => {
    const { deps, repo } = harness();
    repo.findProject = async () => {
      throw new Error('supabase: permission denied for table "projects"');
    };
    const result = await handleIngest(deps, post(createBody()));
    expect(result.status).toBe(500);
    expect(JSON.stringify(result.body)).not.toMatch(/supabase|projects/);
  });
});
