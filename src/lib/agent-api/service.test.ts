/**
 * @vitest-environment node
 *
 * The Agent API handlers (docs/02 §4) against the in-memory repository.
 * Every route gets the same four checks the contract makes universal: a valid
 * call, an invalid body/query (422), no credentials (401) and the wrong scope
 * (403).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  agentDelegateResponseSchema,
  agentNoteResponseSchema,
  agentProjectListResponseSchema,
  agentTaskDetailResponseSchema,
  agentTaskListResponseSchema,
  agentTaskPatchResponseSchema,
  type ApiScope,
  type ErrorEnvelope,
} from "@/lib/contracts";
import type { ApiKeyRecord } from "@/lib/auth/api-keys";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";

import { createMemoryAgentRepository, type MemoryAgentRepository } from "./memory-repository";
import type { AgentDeps } from "./http";
import {
  handleApprove,
  handleComment,
  handleCreateNote,
  handleDelegate,
  handleExternalRef,
  handleGetTask,
  handleListProjects,
  handleListTasks,
  handlePatchTask,
  handleStatus,
} from "./service";

const KEY = generateApiKey();
const KEY_HASH = hashApiKey(KEY);
const KEY_ID = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-09-16T10:00:00.000Z");

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_ID = "22222222-2222-4222-8222-222222222222";
const URGENT_ID = "33333333-3333-4333-8333-333333333331";
const HITL_ID = "33333333-3333-4333-8333-333333333332";
const DONE_ID = "33333333-3333-4333-8333-333333333333";
const SUBTASK_ID = "33333333-3333-4333-8333-333333333334";
const APPROVAL_ID = "55555555-5555-4555-8555-555555555551";
const MISSING_ID = "99999999-9999-4999-8999-999999999999";

let repo: MemoryAgentRepository;
let scopes: ApiScope[];

function seed(): MemoryAgentRepository {
  return createMemoryAgentRepository({
    agents: [{ id: AGENT_ID, slug: "hermes-builder", kind: "ai" }],
    projects: [
      {
        id: PROJECT_ID,
        slug: "torrelume",
        name: "torrelume",
        context_md: "O canvas neural.",
        goals_md: "Entregar o M2.",
      },
    ],
    tasks: [
      {
        id: URGENT_ID,
        title: "Repor o webhook",
        project_id: PROJECT_ID,
        assignee_id: AGENT_ID,
        assignee_type: "ai",
        priority: "urgent",
        status: "in_progress",
        external_ref: "kanban-7",
        created_at: "2026-09-10T08:00:00.000Z",
      },
      {
        id: HITL_ID,
        title: "Aprovar o domínio",
        project_id: PROJECT_ID,
        priority: "high",
        is_ai_blocker: true,
        assignee_type: "admin",
        deadline_at: "2026-09-16T20:00:00.000Z",
        created_at: "2026-09-11T08:00:00.000Z",
      },
      {
        id: DONE_ID,
        title: "Já feito",
        project_id: PROJECT_ID,
        status: "done",
        created_at: "2026-09-09T08:00:00.000Z",
      },
      {
        id: SUBTASK_ID,
        title: "Subtarefa",
        project_id: PROJECT_ID,
        parent_task_id: URGENT_ID,
        created_at: "2026-09-12T08:00:00.000Z",
      },
    ],
    approvals: [{ id: APPROVAL_ID, task_id: HITL_ID, question: "Avanço?" }],
    events: [
      { task_id: URGENT_ID, type: "created", actor: "n8n", created_at: "2026-09-10T08:00:00.000Z" },
    ],
  });
}

function deps(): AgentDeps {
  return {
    repo,
    now: () => NOW,
    lookupApiKey: (hash) =>
      hash === KEY_HASH
        ? {
            id: KEY_ID,
            name: "atlas",
            scopes,
            revoked_at: null,
            suspended_at: null,
            agent_id: null,
          }
        : null,
  };
}

/** `auth` of `null` sends no Authorization header at all. */
function get(path: string, auth: string | null = `Bearer ${KEY}`): Request {
  const headers = new Headers();
  if (auth !== null) headers.set("authorization", auth);
  return new Request(`http://localhost${path}`, { headers });
}

function post(path: string, body: unknown, auth: string | null = `Bearer ${KEY}`): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (auth !== null) headers.set("authorization", auth);
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function envelope(body: unknown): ErrorEnvelope {
  return body as ErrorEnvelope;
}

beforeEach(() => {
  repo = seed();
  scopes = ["agent:read", "agent:act"];
});

function taskRow(id: string) {
  return repo.state.tasks.find((task) => task.id === id)!;
}

describe("GET /api/agent/tasks", () => {
  it("returns open tasks sorted HITL > priority > deadline", async () => {
    const outcome = await handleListTasks(deps(), get("/api/agent/tasks"));

    expect(outcome.status).toBe(200);
    const body = agentTaskListResponseSchema.parse(outcome.body);
    expect(body.count).toBe(3);
    expect(body.tasks.map((task) => task.id)).toEqual([HITL_ID, URGENT_ID, SUBTASK_ID]);
    expect(body.tasks[0]?.project).toEqual({
      id: PROJECT_ID,
      slug: "torrelume",
      name: "torrelume",
    });
    expect(body.tasks[1]?.assignee).toBe("hermes-builder");
  });

  it("says in every answer which tasks carry a colleague's words, and not whose", async () => {
    const colleague = "99999999-9999-4999-8999-999999999999";
    Object.assign(taskRow(URGENT_ID), { edited_by: colleague });
    const list = await handleListTasks(deps(), get("/api/agent/tasks"));
    const marked = (tasks: readonly { id: string; colleague_text: boolean }[]) =>
      tasks.filter((task) => task.colleague_text).map((task) => task.id);
    expect(marked(agentTaskListResponseSchema.parse(list.body).tasks)).toEqual([URGENT_ID]);

    const one = await handleGetTask(deps(), get(`/api/agent/tasks/${URGENT_ID}`), URGENT_ID);
    expect(agentTaskDetailResponseSchema.parse(one.body).task.colleague_text).toBe(true);

    for (const { body } of [list, one]) {
      expect(JSON.stringify(body)).not.toContain(colleague);
    }
  });

  it("filters by project slug, assignee and hitl", async () => {
    const outcome = await handleListTasks(
      deps(),
      get("/api/agent/tasks?project=torrelume&assignee=hermes-builder&hitl=0&limit=10"),
    );

    const body = agentTaskListResponseSchema.parse(outcome.body);
    expect(body.tasks.map((task) => task.id)).toEqual([URGENT_ID]);
  });

  it("lists the owner's tasks whether they are stored as admin or as the owner's row", async () => {
    repo.state.agents.push({
      id: MISSING_ID,
      slug: "owner",
      kind: "human",
      name: "Alex",
      hermes_profile: null,
      created_at: NOW.toISOString(),
    });
    Object.assign(taskRow(SUBTASK_ID), { assignee_type: "human", assignee_id: MISSING_ID });
    const outcome = await handleListTasks(deps(), get("/api/agent/tasks?assignee=owner"));
    const body = agentTaskListResponseSchema.parse(outcome.body);
    expect(body.tasks.map((task) => [task.id, task.assignee])).toEqual([
      [HITL_ID, "owner"],
      [SUBTASK_ID, "owner"],
    ]);
  });

  it("never lists an archived task or one of an archived project, also by status", async () => {
    taskRow(DONE_ID).archived_at = NOW.toISOString();
    const done = await handleListTasks(deps(), get("/api/agent/tasks?status=done"));
    expect(agentTaskListResponseSchema.parse(done.body).tasks).toEqual([]);
    repo.state.projects[0]!.status = "archived";
    const open = await handleListTasks(deps(), get("/api/agent/tasks"));
    expect(agentTaskListResponseSchema.parse(open.body).tasks).toEqual([]);
  });

  it("returns a closed status only when it is asked for", async () => {
    const outcome = await handleListTasks(deps(), get("/api/agent/tasks?status=done"));
    const body = agentTaskListResponseSchema.parse(outcome.body);
    expect(body.tasks.map((task) => task.id)).toEqual([DONE_ID]);
  });

  it("404s on a project that does not exist", async () => {
    const outcome = await handleListTasks(deps(), get("/api/agent/tasks?project=ghost"));
    expect(outcome.status).toBe(404);
    expect(envelope(outcome.body).error.code).toBe("not_found");
  });

  it("422s on an out-of-range limit", async () => {
    const outcome = await handleListTasks(deps(), get("/api/agent/tasks?limit=0"));
    expect(outcome.status).toBe(422);
    expect(envelope(outcome.body).error.code).toBe("validation_failed");
  });

  it("401s without a key", async () => {
    const outcome = await handleListTasks(deps(), get("/api/agent/tasks", null));
    expect(outcome.status).toBe(401);
    expect(outcome.log.source).toBeNull();
  });

  // "Parar tudo" suspends the global keys (Hermes, Atlas): refused like a revoked one.
  it.each([
    ["revoked", { revoked_at: "2026-11-10T21:00:00.000Z", suspended_at: null }],
    [
      "suspended by the kill switch",
      { revoked_at: null, suspended_at: "2026-11-10T21:00:00.000Z" },
    ],
  ])("401s with a %s key, before reading anything", async (_label, state) => {
    const stopped: AgentDeps = {
      ...deps(),
      lookupApiKey: (hash) =>
        hash === KEY_HASH ? { id: KEY_ID, name: "atlas", scopes, agent_id: null, ...state } : null,
    };
    const outcome = await handleListTasks(stopped, get("/api/agent/tasks"));
    expect(outcome.status).toBe(401);
    expect(envelope(outcome.body).error.code).toBe("unauthorized");
    expect(outcome.log.source).toBeNull();
  });

  it("403s when the key lacks agent:read", async () => {
    scopes = ["ingest"];
    const outcome = await handleListTasks(deps(), get("/api/agent/tasks"));
    expect(outcome.status).toBe(403);
    expect(envelope(outcome.body).error.code).toBe("forbidden");
  });

  it("bumps api_keys.last_used_at on a verified call", async () => {
    await handleListTasks(deps(), get("/api/agent/tasks"));
    expect(repo.state.touchedKeys).toEqual([{ id: KEY_ID, at: NOW.toISOString() }]);
  });
});

describe("GET /api/agent/tasks/:id", () => {
  it("returns the task with project context, subtasks, events and approvals", async () => {
    const outcome = await handleGetTask(deps(), get(`/api/agent/tasks/${URGENT_ID}`), URGENT_ID);

    expect(outcome.status).toBe(200);
    const body = agentTaskDetailResponseSchema.parse(outcome.body);
    expect(body.task.id).toBe(URGENT_ID);
    expect(body.project?.context_md).toBe("O canvas neural.");
    expect(body.subtasks.map((task) => task.id)).toEqual([SUBTASK_ID]);
    expect(body.events).toHaveLength(1);
    expect(body.pending_approvals).toEqual([]);
  });

  it("includes pending approvals on a HITL task", async () => {
    const outcome = await handleGetTask(deps(), get(`/api/agent/tasks/${HITL_ID}`), HITL_ID);
    const body = agentTaskDetailResponseSchema.parse(outcome.body);
    expect(body.pending_approvals.map((approval) => approval.id)).toEqual([APPROVAL_ID]);
    expect(body.pending_approvals[0]?.options).toEqual(["approve", "reject"]);
  });

  it("404s on an unknown task", async () => {
    const outcome = await handleGetTask(deps(), get(`/api/agent/tasks/${MISSING_ID}`), MISSING_ID);
    expect(outcome.status).toBe(404);
  });

  it("422s on an id that is not a uuid", async () => {
    const outcome = await handleGetTask(deps(), get("/api/agent/tasks/nope"), "nope");
    expect(outcome.status).toBe(422);
  });

  it("401s without a key", async () => {
    const outcome = await handleGetTask(
      deps(),
      get(`/api/agent/tasks/${URGENT_ID}`, null),
      URGENT_ID,
    );
    expect(outcome.status).toBe(401);
  });

  it("403s when the key lacks agent:read", async () => {
    scopes = ["agent:act"];
    const outcome = await handleGetTask(deps(), get(`/api/agent/tasks/${URGENT_ID}`), URGENT_ID);
    expect(outcome.status).toBe(403);
  });
});

describe("POST /api/agent/tasks/:id/comment", () => {
  it("writes a comment event with the key name as actor", async () => {
    const outcome = await handleComment(
      deps(),
      post(`/api/agent/tasks/${URGENT_ID}/comment`, { note_md: "A correr." }),
      URGENT_ID,
    );

    expect(outcome.status).toBe(200);
    expect(outcome.body).toEqual({ task_id: URGENT_ID, event_id: expect.any(Number) });
    const event = repo.state.events.at(-1);
    expect(event).toMatchObject({ task_id: URGENT_ID, type: "comment", actor: "atlas" });
  });

  it("422s on an empty body", async () => {
    const outcome = await handleComment(
      deps(),
      post(`/api/agent/tasks/${URGENT_ID}/comment`, {}),
      URGENT_ID,
    );
    expect(outcome.status).toBe(422);
    expect(envelope(outcome.body).error.details).toBeDefined();
  });

  it("401s without a key", async () => {
    const outcome = await handleComment(
      deps(),
      post(`/api/agent/tasks/${URGENT_ID}/comment`, { note_md: "x" }, null),
      URGENT_ID,
    );
    expect(outcome.status).toBe(401);
  });

  it("403s when the key lacks agent:act", async () => {
    scopes = ["agent:read"];
    const outcome = await handleComment(
      deps(),
      post(`/api/agent/tasks/${URGENT_ID}/comment`, { note_md: "x" }),
      URGENT_ID,
    );
    expect(outcome.status).toBe(403);
    expect(repo.state.events).toHaveLength(1);
  });

  it("413s on a body over 64 KB", async () => {
    const request = new Request(`http://localhost/api/agent/tasks/${URGENT_ID}/comment`, {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ note_md: "x".repeat(70_000) }),
    });
    const outcome = await handleComment(deps(), request, URGENT_ID);
    expect(outcome.status).toBe(413);
  });
});

describe("POST /api/agent/tasks/:id/status", () => {
  it("moves the task and records the actor", async () => {
    const outcome = await handleStatus(
      deps(),
      post(`/api/agent/tasks/${URGENT_ID}/status`, { status: "review" }),
      URGENT_ID,
    );

    expect(outcome.body).toEqual({ task_id: URGENT_ID, status: "review" });
    expect(repo.state.tasks.find((task) => task.id === URGENT_ID)?.status).toBe("review");
    expect(repo.state.events.at(-1)).toMatchObject({ type: "update", actor: "atlas" });
  });

  it("422s on a status the API may not set", async () => {
    const outcome = await handleStatus(
      deps(),
      post(`/api/agent/tasks/${URGENT_ID}/status`, { status: "inbox" }),
      URGENT_ID,
    );
    expect(outcome.status).toBe(422);
  });

  it("401s without a key", async () => {
    const outcome = await handleStatus(
      deps(),
      post(`/api/agent/tasks/${URGENT_ID}/status`, { status: "done" }, null),
      URGENT_ID,
    );
    expect(outcome.status).toBe(401);
  });

  it("403s when the key lacks agent:act", async () => {
    scopes = ["agent:read"];
    const outcome = await handleStatus(
      deps(),
      post(`/api/agent/tasks/${URGENT_ID}/status`, { status: "done" }),
      URGENT_ID,
    );
    expect(outcome.status).toBe(403);
  });
});

describe("POST /api/agent/tasks/:id/external-ref", () => {
  it("links the Kanban id", async () => {
    const outcome = await handleExternalRef(
      deps(),
      post(`/api/agent/tasks/${SUBTASK_ID}/external-ref`, { external_ref: "torrelume-42" }),
      SUBTASK_ID,
    );

    expect(outcome.body).toEqual({ task_id: SUBTASK_ID, external_ref: "torrelume-42" });
    expect(repo.state.tasks.find((task) => task.id === SUBTASK_ID)?.external_ref).toBe(
      "torrelume-42",
    );
    expect(repo.state.events.at(-1)).toMatchObject({ type: "update", actor: "atlas" });
  });

  it("422s on an empty ref", async () => {
    const outcome = await handleExternalRef(
      deps(),
      post(`/api/agent/tasks/${SUBTASK_ID}/external-ref`, { external_ref: "" }),
      SUBTASK_ID,
    );
    expect(outcome.status).toBe(422);
  });

  it("401s without a key", async () => {
    const outcome = await handleExternalRef(
      deps(),
      post(`/api/agent/tasks/${SUBTASK_ID}/external-ref`, { external_ref: "x" }, null),
      SUBTASK_ID,
    );
    expect(outcome.status).toBe(401);
  });

  it("403s when the key lacks agent:act", async () => {
    scopes = ["agent:read"];
    const outcome = await handleExternalRef(
      deps(),
      post(`/api/agent/tasks/${SUBTASK_ID}/external-ref`, { external_ref: "x" }),
      SUBTASK_ID,
    );
    expect(outcome.status).toBe(403);
  });
});

describe("POST /api/agent/tasks/:id/approve", () => {
  const body = { approval_id: APPROVAL_ID, decision: "approved", answer_md: "Sim, avança." };

  beforeEach(() => {
    scopes = ["agent:read", "agent:act", "approvals:decide"];
  });

  const approve = (
    key: Partial<ApiKeyRecord> = {},
    resumeApproval = vi.fn(async () => undefined),
  ) =>
    handleApprove(
      {
        ...deps(),
        resumeApproval,
        lookupApiKey: () => ({
          id: KEY_ID,
          name: "atlas",
          scopes,
          revoked_at: null,
          suspended_at: null,
          agent_id: null,
          ...key,
        }),
      },
      post(`/api/agent/tasks/${HITL_ID}/approve`, body),
      HITL_ID,
    );

  it("403s with agent:act alone: deciding is a scope of its own", async () => {
    scopes = ["agent:read", "agent:act", "ingest", "tasks:any"];
    const outcome = await approve();
    expect(outcome.status).toBe(403);
    expect(envelope(outcome.body).error.details).toMatchObject({ required: "approvals:decide" });
    expect(repo.state.approvals[0]?.decision).toBe("pending");
  });

  it.each<[string, () => void, Partial<ApiKeyRecord>]>([
    [
      "the same key",
      () => (repo.state.approvals[0]!.requested_by_key_id = KEY_ID),
      { name: "renamed" },
    ],
    [
      "another key of the same agent",
      () => (repo.state.approvals[0]!.requested_by_agent_id = AGENT_ID),
      { id: MISSING_ID, name: "second key", agent_id: AGENT_ID },
    ],
    [
      "a new key with the old one's name",
      () => (taskRow(HITL_ID).source = "Atlas "),
      { id: MISSING_ID, name: "atlas" },
    ],
    [
      "the agent that asked over MCP",
      () => (taskRow(HITL_ID).source = "agent:hermes-builder"),
      { name: "worker", agent_id: AGENT_ID },
    ],
    [
      "the worker key of the agent that asked over MCP",
      () => (taskRow(HITL_ID).source = "agent:hermes-builder"),
      { name: "hermes:hermes-builder" },
    ],
  ])("403s when the request was filed by %s, and resumes nothing", async (_label, file, key) => {
    file();
    const resume = vi.fn(async () => undefined);
    const outcome = await approve(key, resume);
    expect(outcome.status).toBe(403);
    expect(envelope(outcome.body).error.details).toEqual({ reason: "own_request" });
    expect(repo.state.approvals[0]?.decision).toBe("pending");
    expect(resume).not.toHaveBeenCalled();
  });

  it("relays the owner's answer to a request another worker filed", async () => {
    taskRow(HITL_ID).source = "hermes:hermes-builder";
    repo.state.approvals[0]!.requested_by_key_id = MISSING_ID;
    repo.state.approvals[0]!.requested_by_agent_id = AGENT_ID;
    expect((await approve()).status).toBe(200);
  });

  it("resolves the approval, clears the blocker and re-opens the task", async () => {
    const outcome = await handleApprove(
      deps(),
      post(`/api/agent/tasks/${HITL_ID}/approve`, body),
      HITL_ID,
    );

    expect(outcome.status).toBe(200);
    expect(outcome.body).toEqual({
      task_id: HITL_ID,
      approval_id: APPROVAL_ID,
      decision: "approved",
      status: "todo",
      is_ai_blocker: false,
    });

    const approval = repo.state.approvals[0];
    expect(approval).toMatchObject({
      decision: "approved",
      answer_md: "Sim, avança.",
      // The key is named `atlas`, so the answer came through Atlas (docs/01 §2).
      decided_via: "atlas",
      decided_at: NOW.toISOString(),
    });
    expect(repo.state.events.at(-1)).toMatchObject({ type: "approval.decided", actor: "atlas" });
  });

  it("hands the decision to the Hermes resume hook", async () => {
    const resumeApproval = vi.fn(async () => undefined);
    const withResume: AgentDeps = { ...deps(), resumeApproval };

    const outcome = await handleApprove(
      withResume,
      post(`/api/agent/tasks/${HITL_ID}/approve`, body),
      HITL_ID,
    );

    expect(outcome.status).toBe(200);
    expect(resumeApproval).toHaveBeenCalledWith({
      approvalTaskId: HITL_ID,
      decision: "approved",
      answer: "Sim, avança.",
    });
  });

  it("records decided_via 'api' for any other key", async () => {
    const withWorkerKey: AgentDeps = {
      ...deps(),
      lookupApiKey: () => ({
        id: KEY_ID,
        name: "hermes:builder",
        scopes,
        revoked_at: null,
        suspended_at: null,
        agent_id: null,
      }),
    };
    await handleApprove(withWorkerKey, post(`/api/agent/tasks/${HITL_ID}/approve`, body), HITL_ID);
    expect(repo.state.approvals[0]?.decided_via).toBe("api");
  });

  it("409s when the approval was already decided", async () => {
    await handleApprove(deps(), post(`/api/agent/tasks/${HITL_ID}/approve`, body), HITL_ID);
    const outcome = await handleApprove(
      deps(),
      post(`/api/agent/tasks/${HITL_ID}/approve`, { ...body, decision: "rejected" }),
      HITL_ID,
    );

    expect(outcome.status).toBe(409);
    expect(repo.state.approvals[0]?.decision).toBe("approved");
  });

  it("409s when a concurrent caller decides the approval between read and write", async () => {
    const concurrent: AgentDeps = {
      ...deps(),
      repo: {
        ...repo,
        decideApproval: async (input) => {
          // Simulate the other caller winning the compare-and-set first.
          const row = repo.state.approvals.find((approval) => approval.id === input.approvalId);
          if (row) row.decision = "rejected";
          return repo.decideApproval(input);
        },
      },
    };

    const outcome = await handleApprove(
      concurrent,
      post(`/api/agent/tasks/${HITL_ID}/approve`, body),
      HITL_ID,
    );

    expect(outcome.status).toBe(409);
  });

  it("404s when the approval belongs to another task", async () => {
    const outcome = await handleApprove(
      deps(),
      post(`/api/agent/tasks/${URGENT_ID}/approve`, body),
      URGENT_ID,
    );
    expect(outcome.status).toBe(404);
  });

  it("422s on a decision the contract does not allow", async () => {
    const outcome = await handleApprove(
      deps(),
      post(`/api/agent/tasks/${HITL_ID}/approve`, {
        approval_id: APPROVAL_ID,
        decision: "pending",
      }),
      HITL_ID,
    );
    expect(outcome.status).toBe(422);
  });

  it("401s without a key", async () => {
    const outcome = await handleApprove(
      deps(),
      post(`/api/agent/tasks/${HITL_ID}/approve`, body, null),
      HITL_ID,
    );
    expect(outcome.status).toBe(401);
  });

  it("403s when the key only reads", async () => {
    scopes = ["agent:read"];
    const outcome = await handleApprove(
      deps(),
      post(`/api/agent/tasks/${HITL_ID}/approve`, body),
      HITL_ID,
    );
    expect(outcome.status).toBe(403);
    expect(repo.state.approvals[0]?.decision).toBe("pending");
  });
});

/* -------------------------------------------------------------------------- */
/* The later routes of docs/02 §4 (ADR-0009)                                  */
/* -------------------------------------------------------------------------- */

const OTHER_PROJECT_ID = "11111111-1111-4111-8111-111111111112";
const ARCHIVED_PROJECT_ID = "11111111-1111-4111-8111-111111111113";
const HUMAN_AGENT_ID = "22222222-2222-4222-8222-222222222223";
const INBOX_ID = "33333333-3333-4333-8333-333333333335";
const FILED_ID = "33333333-3333-4333-8333-333333333336";
const DELEGATED_ID = "33333333-3333-4333-8333-333333333337";

/**
 * A board of its own for the four write routes: two live projects (so "sorted by
 * name" can fail), one archived (the 404 target), an AI agent with a Hermes
 * profile and one without, plus an inbox task and a filed one for the status
 * side-effects.
 */
function seedAtlas(): MemoryAgentRepository {
  return createMemoryAgentRepository({
    agents: [
      { id: AGENT_ID, slug: "dev", kind: "ai", name: "Dev", hermes_profile: "dev" },
      { id: HUMAN_AGENT_ID, slug: "owner", kind: "human", name: "Alex" },
    ],
    projects: [
      { id: PROJECT_ID, slug: "zulu", name: "Zulu", summary: "o último" },
      { id: OTHER_PROJECT_ID, slug: "alfa", name: "Alfa", status: "paused" },
      {
        id: ARCHIVED_PROJECT_ID,
        slug: "morto",
        name: "Morto",
        status: "archived",
        archived_at: "2026-09-01T00:00:00.000Z",
      },
    ],
    tasks: [
      { id: INBOX_ID, title: "Sem projeto", project_id: null, status: "inbox" },
      { id: FILED_ID, title: "No Zulu", project_id: PROJECT_ID, is_ai_blocker: true },
      { id: DONE_ID, title: "Fechada", project_id: PROJECT_ID, status: "done" },
      {
        id: DELEGATED_ID,
        title: "Já delegada",
        project_id: PROJECT_ID,
        external_ref: "kanban-9",
      },
    ],
  });
}

function patch(path: string, body: unknown, auth: string | null = `Bearer ${KEY}`): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (auth !== null) headers.set("authorization", auth);
  return new Request(`http://localhost${path}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify(body),
  });
}

describe("GET /api/agent/projects", () => {
  beforeEach(() => {
    repo = seedAtlas();
  });

  it("returns every non-archived project sorted by name, with the two counts", async () => {
    const outcome = await handleListProjects(deps(), get("/api/agent/projects"));

    expect(outcome.status).toBe(200);
    const body = agentProjectListResponseSchema.parse(outcome.body);
    expect(body.projects.map((project) => project.slug)).toEqual(["alfa", "zulu"]);
    expect(body.projects[1]).toEqual({
      id: PROJECT_ID,
      slug: "zulu",
      name: "Zulu",
      status: "active",
      summary: "o último",
      // `DONE_ID` is closed, so it counts for neither.
      pending_count: 2,
      hitl_count: 1,
    });
    expect(body.projects[0]?.pending_count).toBe(0);
  });

  it("401s without a key and 403s without agent:read", async () => {
    expect((await handleListProjects(deps(), get("/api/agent/projects", null))).status).toBe(401);
    scopes = ["ingest"];
    expect((await handleListProjects(deps(), get("/api/agent/projects"))).status).toBe(403);
  });
});

describe("POST /api/agent/projects/:ref/notes", () => {
  beforeEach(() => {
    repo = seedAtlas();
  });

  it("stores the note against the slug with the key name as author", async () => {
    const outcome = await handleCreateNote(
      deps(),
      post("/api/agent/projects/zulu/notes", {
        body_md: "Falta criar o logótipo.",
        category: "idea",
        tags: ["#Brand", "brand", " infra "],
      }),
      "zulu",
    );

    expect(outcome.status).toBe(201);
    expect(agentNoteResponseSchema.parse(outcome.body).note_id).toEqual(expect.any(String));
    expect(repo.state.notes).toHaveLength(1);
    expect(repo.state.notes[0]).toMatchObject({
      project_id: PROJECT_ID,
      body_md: "Falta criar o logótipo.",
      category: "idea",
      tags: ["brand", "infra"],
      source: "api",
      author_kind: "agent",
      author_label: "agent:atlas",
    });
  });

  it("defaults the category to 'note' and resolves a uuid ref", async () => {
    await handleCreateNote(
      deps(),
      post(`/api/agent/projects/${PROJECT_ID}/notes`, { body_md: "uma nota" }),
      PROJECT_ID,
    );

    expect(repo.state.notes[0]).toMatchObject({
      category: "note",
      tags: [],
      project_id: PROJECT_ID,
    });
  });

  it("404s on an unknown project and on an archived one", async () => {
    const unknown = await handleCreateNote(
      deps(),
      post("/api/agent/projects/nada/notes", { body_md: "x" }),
      "nada",
    );
    expect(unknown.status).toBe(404);

    const archived = await handleCreateNote(
      deps(),
      post("/api/agent/projects/morto/notes", { body_md: "x" }),
      "morto",
    );
    expect(archived.status).toBe(404);
    expect(repo.state.notes).toHaveLength(0);
  });

  it("422s on an empty body and 403s without agent:act", async () => {
    expect(
      (await handleCreateNote(deps(), post("/api/agent/projects/zulu/notes", {}), "zulu")).status,
    ).toBe(422);

    scopes = ["agent:read"];
    const forbidden = await handleCreateNote(
      deps(),
      post("/api/agent/projects/zulu/notes", { body_md: "x" }),
      "zulu",
    );
    expect(forbidden.status).toBe(403);
    expect(repo.state.notes).toHaveLength(0);
  });
});

describe("PATCH /api/agent/tasks/:id", () => {
  beforeEach(() => {
    repo = seedAtlas();
  });

  it("edits the plain fields and emits one task.updated event", async () => {
    const outcome = await handlePatchTask(
      deps(),
      patch(`/api/agent/tasks/${FILED_ID}`, {
        title: "Novo título",
        description_md: "outro brief",
        priority: "urgent",
        deadline_at: "2026-09-20T10:00:00.000Z",
      }),
      FILED_ID,
    );

    expect(outcome.status).toBe(200);
    const body = agentTaskPatchResponseSchema.parse(outcome.body);
    expect(body.task).toMatchObject({
      id: FILED_ID,
      title: "Novo título",
      description_md: "outro brief",
      priority: "urgent",
      deadline_at: "2026-09-20T10:00:00.000Z",
    });
    expect(repo.state.events.at(-1)).toMatchObject({
      task_id: FILED_ID,
      type: "task.updated",
      actor: "atlas",
      payload: {
        via: "agent-api",
        fields: ["title", "description_md", "priority", "deadline_at"],
      },
    });
  });

  it("promotes an inbox task to todo when it is filed into a project", async () => {
    const outcome = await handlePatchTask(
      deps(),
      patch(`/api/agent/tasks/${INBOX_ID}`, { project: "zulu" }),
      INBOX_ID,
    );

    expect(outcome.status).toBe(200);
    const task = repo.state.tasks.find((row) => row.id === INBOX_ID);
    expect(task).toMatchObject({ project_id: PROJECT_ID, status: "todo" });
    expect(agentTaskPatchResponseSchema.parse(outcome.body).task.project).toMatchObject({
      slug: "zulu",
    });
  });

  it("returns a filed task to the inbox when the project is cleared", async () => {
    const outcome = await handlePatchTask(
      deps(),
      patch(`/api/agent/tasks/${FILED_ID}`, { project: null }),
      FILED_ID,
    );

    expect(outcome.status).toBe(200);
    expect(repo.state.tasks.find((row) => row.id === FILED_ID)).toMatchObject({
      project_id: null,
      status: "inbox",
    });
    expect(agentTaskPatchResponseSchema.parse(outcome.body).task.project).toBeNull();
  });

  it("resolves an assignee slug to its id and kind, and null to unassigned", async () => {
    await handlePatchTask(
      deps(),
      patch(`/api/agent/tasks/${FILED_ID}`, { assignee: "owner" }),
      FILED_ID,
    );
    expect(repo.state.tasks.find((row) => row.id === FILED_ID)).toMatchObject({
      assignee_id: HUMAN_AGENT_ID,
      assignee_type: "human",
    });

    await handlePatchTask(
      deps(),
      patch(`/api/agent/tasks/${FILED_ID}`, { assignee: "dev" }),
      FILED_ID,
    );
    expect(repo.state.tasks.find((row) => row.id === FILED_ID)).toMatchObject({
      assignee_id: AGENT_ID,
      assignee_type: "ai",
    });

    await handlePatchTask(
      deps(),
      patch(`/api/agent/tasks/${FILED_ID}`, { assignee: null }),
      FILED_ID,
    );
    expect(repo.state.tasks.find((row) => row.id === FILED_ID)).toMatchObject({
      assignee_id: null,
      assignee_type: "unassigned",
    });
  });

  it("404s on an unknown task, project or agent, writing nothing", async () => {
    expect(
      (
        await handlePatchTask(
          deps(),
          patch(`/api/agent/tasks/${MISSING_ID}`, { title: "x" }),
          MISSING_ID,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await handlePatchTask(
          deps(),
          patch(`/api/agent/tasks/${FILED_ID}`, { project: "nada" }),
          FILED_ID,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await handlePatchTask(
          deps(),
          patch(`/api/agent/tasks/${FILED_ID}`, { project: "morto" }),
          FILED_ID,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await handlePatchTask(
          deps(),
          patch(`/api/agent/tasks/${FILED_ID}`, { assignee: "ninguem" }),
          FILED_ID,
        )
      ).status,
    ).toBe(404);
    expect(repo.state.events).toHaveLength(0);
  });

  it("422s on an empty patch and 403s without agent:act", async () => {
    expect(
      (await handlePatchTask(deps(), patch(`/api/agent/tasks/${FILED_ID}`, {}), FILED_ID)).status,
    ).toBe(422);

    scopes = ["agent:read"];
    const forbidden = await handlePatchTask(
      deps(),
      patch(`/api/agent/tasks/${FILED_ID}`, { title: "x" }),
      FILED_ID,
    );
    expect(forbidden.status).toBe(403);
    expect(repo.state.events).toHaveLength(0);
  });
});

describe("POST /api/agent/tasks/:id/delegate", () => {
  let delegate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    repo = seedAtlas();
    delegate = vi.fn(async () => ({ ok: true, external_ref: `torrelume:${FILED_ID}` }));
  });

  function delegateDeps(): AgentDeps {
    return { ...deps(), delegate: delegate as unknown as AgentDeps["delegate"] };
  }

  it("202s with the Kanban reference and hands the core the AI agent", async () => {
    const outcome = await handleDelegate(
      delegateDeps(),
      post(`/api/agent/tasks/${FILED_ID}/delegate`, { agent: "dev", instructions_md: "faz isto" }),
      FILED_ID,
    );

    expect(outcome.status).toBe(202);
    expect(agentDelegateResponseSchema.parse(outcome.body)).toEqual({
      external_ref: `torrelume:${FILED_ID}`,
    });
    expect(delegate).toHaveBeenCalledTimes(1);
    expect(delegate.mock.calls[0]?.[0]).toMatchObject({
      task: { id: FILED_ID },
      agent: { id: AGENT_ID, slug: "dev", name: "Dev", hermes_profile: "dev" },
      actor: "atlas",
      via: "agent-api",
      brief: "faz isto",
    });
  });

  it("403s when a worker key delegates somebody else's task to its own agent", async () => {
    // The key now belongs to "dev"; the task was filed by another key and is nobody's.
    const asWorker = (extra: ApiScope[]): AgentDeps => {
      const base = delegateDeps();
      return {
        ...base,
        lookupApiKey: async (hash) => {
          const row = await base.lookupApiKey(hash);
          return row === null
            ? null
            : { ...row, name: "hermes:dev", agent_id: AGENT_ID, scopes: [...scopes, ...extra] };
        },
      };
    };
    const ask = (deps: AgentDeps) =>
      handleDelegate(
        deps,
        post(`/api/agent/tasks/${FILED_ID}/delegate`, { agent: "dev" }),
        FILED_ID,
      );

    const refused = await ask(asWorker([]));
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: { details: { reason: "not_task_owner" } } });
    expect(delegate).not.toHaveBeenCalled();

    // A key trusted with every task still may.
    expect((await ask(asWorker(["tasks:any"]))).status).toBe(202);
  });

  it("502s with code hermes_failed when the bridge refuses", async () => {
    delegate.mockResolvedValue({
      ok: false,
      kind: "hermes",
      code: "http_error",
      status: 502,
      message: "hermes: HTTP 502",
    });

    const outcome = await handleDelegate(
      delegateDeps(),
      post(`/api/agent/tasks/${FILED_ID}/delegate`, { agent: "dev" }),
      FILED_ID,
    );

    expect(outcome.status).toBe(502);
    expect(envelope(outcome.body).error.code).toBe("hermes_failed");
    expect(envelope(outcome.body).error.message).toContain("hermes: HTTP 502");
  });

  it("409s when the task already carries an external_ref", async () => {
    const outcome = await handleDelegate(
      delegateDeps(),
      post(`/api/agent/tasks/${DELEGATED_ID}/delegate`, { agent: "dev" }),
      DELEGATED_ID,
    );

    expect(outcome.status).toBe(409);
    expect(delegate).not.toHaveBeenCalled();
  });

  it("404s on an unknown task or agent and 400s on a human one", async () => {
    expect(
      (
        await handleDelegate(
          delegateDeps(),
          post(`/api/agent/tasks/${MISSING_ID}/delegate`, { agent: "dev" }),
          MISSING_ID,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await handleDelegate(
          delegateDeps(),
          post(`/api/agent/tasks/${FILED_ID}/delegate`, { agent: "ninguem" }),
          FILED_ID,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await handleDelegate(
          delegateDeps(),
          post(`/api/agent/tasks/${FILED_ID}/delegate`, { agent: "owner" }),
          FILED_ID,
        )
      ).status,
    ).toBe(400);
    expect(delegate).not.toHaveBeenCalled();
  });

  it("403s without agent:act, before the bridge is touched", async () => {
    scopes = ["agent:read"];
    const outcome = await handleDelegate(
      delegateDeps(),
      post(`/api/agent/tasks/${FILED_ID}/delegate`, { agent: "dev" }),
      FILED_ID,
    );

    expect(outcome.status).toBe(403);
    expect(delegate).not.toHaveBeenCalled();
  });
});
