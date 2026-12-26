/**
 * @vitest-environment node
 *
 * The Agent API route wrappers (docs/02 §4): real handlers,
 * mocked dependency factory, in-memory repository. Each route is checked for a
 * valid call, a rejected one, and the single structured log line the wrapper
 * must emit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentDeps } from "@/lib/agent-api/http";
import {
  createMemoryAgentRepository,
  type MemoryAgentRepository,
} from "@/lib/agent-api/memory-repository";
import type { ApiScope, ErrorEnvelope } from "@/lib/contracts";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";

const state = vi.hoisted(() => ({ deps: null as AgentDeps | null, throwOnBuild: false }));

const delegate = vi.fn();

vi.mock("@/lib/agent-api/deps", () => ({
  createAgentDeps: (): AgentDeps => {
    if (state.throwOnBuild)
      throw new Error("Missing environment variable SUPABASE_SERVICE_ROLE_KEY");
    if (!state.deps) throw new Error("test deps not set");
    return state.deps;
  },
}));

const listRoute = await import("./tasks/route");
const detailRoute = await import("./tasks/[id]/route");
const commentRoute = await import("./tasks/[id]/comment/route");
const statusRoute = await import("./tasks/[id]/status/route");
const externalRefRoute = await import("./tasks/[id]/external-ref/route");
const approveRoute = await import("./tasks/[id]/approve/route");
const briefingRoute = await import("./briefing/route");
// ADR-0009 — the Atlas write surface.
const projectsRoute = await import("./projects/route");
const notesRoute = await import("./projects/[ref]/notes/route");
const delegateRoute = await import("./tasks/[id]/delegate/route");

const KEY = generateApiKey();
const KEY_HASH = hashApiKey(KEY);
const TASK_ID = "33333333-3333-4333-8333-333333333331";
const APPROVAL_ID = "55555555-5555-4555-8555-555555555551";

let repo: MemoryAgentRepository;
let scopes: ApiScope[];
let logs: string[];
let errorLogs: string[];

const context = { params: Promise.resolve({ id: TASK_ID }) };

function url(path: string): string {
  return `http://localhost/api/agent${path}`;
}

function get(path: string, auth: string | null = `Bearer ${KEY}`): Request {
  const headers = new Headers();
  if (auth !== null) headers.set("authorization", auth);
  return new Request(url(path), { headers });
}

function post(path: string, body: unknown, auth: string | null = `Bearer ${KEY}`): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (auth !== null) headers.set("authorization", auth);
  return new Request(url(path), { method: "POST", headers, body: JSON.stringify(body) });
}

function lastLog(): Record<string, unknown> {
  return JSON.parse(logs[logs.length - 1] ?? "{}") as Record<string, unknown>;
}

beforeEach(() => {
  repo = createMemoryAgentRepository({
    agents: [
      {
        id: "66666666-6666-4666-8666-666666666666",
        slug: "dev",
        kind: "ai",
        name: "Dev",
        hermes_profile: "dev",
      },
    ],
    projects: [
      { id: "11111111-1111-4111-8111-111111111111", slug: "torrelume", name: "torrelume" },
    ],
    tasks: [
      {
        id: TASK_ID,
        title: "Aprovar o domínio",
        project_id: "11111111-1111-4111-8111-111111111111",
        priority: "high",
        is_ai_blocker: true,
      },
    ],
    approvals: [{ id: APPROVAL_ID, task_id: TASK_ID, question: "Avanço?" }],
  });
  scopes = ["agent:read", "agent:act"];
  state.throwOnBuild = false;
  delegate.mockReset();
  delegate.mockResolvedValue({ ok: true, external_ref: `torrelume:${TASK_ID}` });
  state.deps = {
    repo,
    now: () => new Date("2026-09-16T10:00:00.000Z"),
    delegate,
    lookupApiKey: (hash) =>
      hash === KEY_HASH
        ? {
            id: "44444444-4444-4444-8444-444444444444",
            name: "atlas",
            scopes,
            revoked_at: null,
            suspended_at: null,
            agent_id: null,
          }
        : null,
  };
  logs = [];
  errorLogs = [];
  vi.spyOn(console, "info").mockImplementation((line: unknown) => {
    logs.push(String(line));
  });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    errorLogs.push(String(line));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/agent/tasks", () => {
  it("lists tasks and logs one line", async () => {
    const response = await listRoute.GET(get("/tasks"));

    expect(response.status).toBe(200);
    const body = (await response.json()) as { count: number };
    expect(body.count).toBe(1);
    expect(logs).toHaveLength(1);
    expect(lastLog()).toMatchObject({ route: "agent.tasks.list", status: 200, source: "atlas" });
    expect(typeof lastLog()["duration"]).toBe("number");
    expect(typeof lastLog()["request_id"]).toBe("string");
  });

  it("401s without a key", async () => {
    const response = await listRoute.GET(get("/tasks", null));
    expect(response.status).toBe(401);
    expect((await response.json()) as ErrorEnvelope).toEqual({
      error: { code: "unauthorized", message: "Missing or malformed API key" },
    });
  });

  it("403s without agent:read", async () => {
    scopes = ["ingest"];
    const response = await listRoute.GET(get("/tasks"));
    expect(response.status).toBe(403);
  });

  it("never leaks a stack trace when the dependencies cannot be built", async () => {
    state.throwOnBuild = true;
    const response = await listRoute.GET(get("/tasks"));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "internal_error", message: "Internal error" },
    });
    // An unexpected throw (missing env) logs once, to stderr only.
    expect(logs).toHaveLength(0);
    expect(errorLogs).toHaveLength(1);
    expect(errorLogs[0]).toContain("internal_error");
  });
});

describe("GET /api/agent/tasks/:id", () => {
  it("returns the task detail", async () => {
    const response = await detailRoute.GET(get(`/tasks/${TASK_ID}`), context);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { task: { id: string } };
    expect(body.task.id).toBe(TASK_ID);
    expect(lastLog()).toMatchObject({ route: "agent.tasks.get", task_id: TASK_ID });
  });

  it("401s without a key", async () => {
    const response = await detailRoute.GET(get(`/tasks/${TASK_ID}`, null), context);
    expect(response.status).toBe(401);
  });

  it("403s without agent:read", async () => {
    scopes = ["agent:act"];
    const response = await detailRoute.GET(get(`/tasks/${TASK_ID}`), context);
    expect(response.status).toBe(403);
  });
});

describe("POST /api/agent/tasks/:id/comment", () => {
  it("records the comment", async () => {
    const response = await commentRoute.POST(
      post(`/tasks/${TASK_ID}/comment`, { note_md: "A postos." }),
      context,
    );

    expect(response.status).toBe(200);
    expect(repo.state.events.at(-1)).toMatchObject({ type: "comment", actor: "atlas" });
  });

  it("422s on an invalid body", async () => {
    const response = await commentRoute.POST(post(`/tasks/${TASK_ID}/comment`, {}), context);
    expect(response.status).toBe(422);
    expect(((await response.json()) as ErrorEnvelope).error.code).toBe("validation_failed");
  });

  it("401s without a key", async () => {
    const response = await commentRoute.POST(
      post(`/tasks/${TASK_ID}/comment`, { note_md: "x" }, null),
      context,
    );
    expect(response.status).toBe(401);
  });

  it("403s without agent:act", async () => {
    scopes = ["agent:read"];
    const response = await commentRoute.POST(
      post(`/tasks/${TASK_ID}/comment`, { note_md: "x" }),
      context,
    );
    expect(response.status).toBe(403);
  });
});

describe("POST /api/agent/tasks/:id/status", () => {
  it("moves the task", async () => {
    const response = await statusRoute.POST(
      post(`/tasks/${TASK_ID}/status`, { status: "in_progress" }),
      context,
    );

    expect(response.status).toBe(200);
    expect(repo.state.tasks[0]?.status).toBe("in_progress");
  });

  it("422s on a status outside the contract", async () => {
    const response = await statusRoute.POST(
      post(`/tasks/${TASK_ID}/status`, { status: "archived" }),
      context,
    );
    expect(response.status).toBe(422);
  });

  it("401s without a key", async () => {
    const response = await statusRoute.POST(
      post(`/tasks/${TASK_ID}/status`, { status: "todo" }, null),
      context,
    );
    expect(response.status).toBe(401);
  });

  it("403s without agent:act", async () => {
    scopes = ["agent:read"];
    const response = await statusRoute.POST(
      post(`/tasks/${TASK_ID}/status`, { status: "todo" }),
      context,
    );
    expect(response.status).toBe(403);
  });
});

describe("POST /api/agent/tasks/:id/external-ref", () => {
  it("links the Kanban id", async () => {
    const response = await externalRefRoute.POST(
      post(`/tasks/${TASK_ID}/external-ref`, { external_ref: "torrelume-9" }),
      context,
    );

    expect(response.status).toBe(200);
    expect(repo.state.tasks[0]?.external_ref).toBe("torrelume-9");
  });

  it("422s on an invalid body", async () => {
    const response = await externalRefRoute.POST(
      post(`/tasks/${TASK_ID}/external-ref`, { external_ref: 7 }),
      context,
    );
    expect(response.status).toBe(422);
  });

  it("401s without a key", async () => {
    const response = await externalRefRoute.POST(
      post(`/tasks/${TASK_ID}/external-ref`, { external_ref: "x" }, null),
      context,
    );
    expect(response.status).toBe(401);
  });

  it("403s without agent:act", async () => {
    scopes = ["agent:read"];
    const response = await externalRefRoute.POST(
      post(`/tasks/${TASK_ID}/external-ref`, { external_ref: "x" }),
      context,
    );
    expect(response.status).toBe(403);
  });
});

describe("POST /api/agent/tasks/:id/approve", () => {
  beforeEach(() => {
    scopes = ["agent:read", "agent:act", "approvals:decide"];
  });

  const body = { approval_id: APPROVAL_ID, decision: "approved" };

  it("resolves the approval", async () => {
    const response = await approveRoute.POST(post(`/tasks/${TASK_ID}/approve`, body), context);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      task_id: TASK_ID,
      approval_id: APPROVAL_ID,
      decision: "approved",
      status: "todo",
      is_ai_blocker: false,
    });
  });

  it("422s on an invalid body", async () => {
    const response = await approveRoute.POST(
      post(`/tasks/${TASK_ID}/approve`, { approval_id: "nope", decision: "approved" }),
      context,
    );
    expect(response.status).toBe(422);
  });

  it("401s without a key", async () => {
    const response = await approveRoute.POST(
      post(`/tasks/${TASK_ID}/approve`, body, null),
      context,
    );
    expect(response.status).toBe(401);
  });

  it("403s without approvals:decide, agent:act or not", async () => {
    scopes = ["agent:read", "agent:act"];
    const response = await approveRoute.POST(post(`/tasks/${TASK_ID}/approve`, body), context);
    expect(response.status).toBe(403);
    expect(repo.state.approvals[0]?.decision).toBe("pending");
  });

  // ADR-0026 D2, fact 2 — Atlas may decide approvals; it must never open its own mail window.
  describe("refuses a mail grant", () => {
    const GRANT_ID = "77777777-7777-4777-8777-777777777771";

    it("403 mail_grant when the approval id is a mail grant, and decides nothing", async () => {
      repo.state.mailGrantIds.push(GRANT_ID);
      const decide = vi.spyOn(repo, "decideApproval");
      const response = await approveRoute.POST(
        post(`/tasks/${TASK_ID}/approve`, { approval_id: GRANT_ID, decision: "approved" }),
        context,
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: { code: "forbidden", details: { reason: "mail_grant" } },
      });
      expect(decide).not.toHaveBeenCalled();
      expect(repo.state.approvals[0]?.decision).toBe("pending");
      expect(lastLog()).toMatchObject({ status: 403, error: "forbidden" });
    });

    it("403 mail_grant when the task id is a mail grant", async () => {
      repo.state.mailGrantIds.push(GRANT_ID);
      const decide = vi.spyOn(repo, "decideApproval");
      const response = await approveRoute.POST(
        post(`/tasks/${GRANT_ID}/approve`, { approval_id: APPROVAL_ID, decision: "approved" }),
        { params: Promise.resolve({ id: GRANT_ID }) },
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { details: { reason: "mail_grant" } } });
      expect(decide).not.toHaveBeenCalled();
    });
  });
});

describe("GET /api/agent/briefing", () => {
  it("returns the briefing with a spoken summary", async () => {
    const response = await briefingRoute.GET(get("/briefing"));

    expect(response.status).toBe(200);
    const body = (await response.json()) as { text_pt: string; approvals: unknown[] };
    expect(body.approvals).toHaveLength(1);
    expect(body.text_pt).toContain("1 aprovação pendente");
    expect(lastLog()).toMatchObject({ route: "agent.briefing", status: 200 });
  });

  it("401s without a key", async () => {
    const response = await briefingRoute.GET(get("/briefing", null));
    expect(response.status).toBe(401);
  });

  it("403s without agent:read", async () => {
    scopes = ["agent:act"];
    const response = await briefingRoute.GET(get("/briefing"));
    expect(response.status).toBe(403);
  });
});

/* -------------------------------------------------------------------------- */
/* The task write addendum (ADR-0009)                                          */
/* -------------------------------------------------------------------------- */

function patch(path: string, body: unknown, auth: string | null = `Bearer ${KEY}`): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (auth !== null) headers.set("authorization", auth);
  return new Request(url(path), { method: "PATCH", headers, body: JSON.stringify(body) });
}

describe("GET /api/agent/projects", () => {
  it("lists the projects and logs its own route name", async () => {
    const response = await projectsRoute.GET(get("/projects"));

    expect(response.status).toBe(200);
    const body = (await response.json()) as { projects: { slug: string }[] };
    expect(body.projects).toHaveLength(1);
    expect(lastLog()).toMatchObject({ route: "agent.projects.list", status: 200, source: "atlas" });
  });

  it("403s without agent:read", async () => {
    scopes = ["ingest"];
    expect((await projectsRoute.GET(get("/projects"))).status).toBe(403);
  });
});

describe("POST /api/agent/projects/:ref/notes", () => {
  const noteContext = { params: Promise.resolve({ ref: "torrelume" }) };

  it("201s and stores the note", async () => {
    const response = await notesRoute.POST(
      post("/projects/torrelume/notes", { body_md: "uma nota" }),
      noteContext,
    );

    expect(response.status).toBe(201);
    expect(repo.state.notes).toHaveLength(1);
    expect(lastLog()).toMatchObject({ route: "agent.projects.notes.create", status: 201 });
  });

  it("404s on an unknown project", async () => {
    const response = await notesRoute.POST(post("/projects/nada/notes", { body_md: "x" }), {
      params: Promise.resolve({ ref: "nada" }),
    });
    expect(response.status).toBe(404);
  });

  it("403s without agent:act", async () => {
    scopes = ["agent:read"];
    const response = await notesRoute.POST(
      post("/projects/torrelume/notes", { body_md: "x" }),
      noteContext,
    );
    expect(response.status).toBe(403);
  });
});

describe("PATCH /api/agent/tasks/:id", () => {
  it("patches the task and logs the task id", async () => {
    const response = await detailRoute.PATCH(
      patch(`/tasks/${TASK_ID}`, { title: "Outro título" }),
      context,
    );

    expect(response.status).toBe(200);
    expect(repo.state.tasks[0]?.title).toBe("Outro título");
    expect(lastLog()).toMatchObject({ route: "agent.tasks.patch", task_id: TASK_ID });
  });

  it("422s on an empty patch and 403s without agent:act", async () => {
    expect((await detailRoute.PATCH(patch(`/tasks/${TASK_ID}`, {}), context)).status).toBe(422);
    scopes = ["agent:read"];
    expect(
      (await detailRoute.PATCH(patch(`/tasks/${TASK_ID}`, { title: "x" }), context)).status,
    ).toBe(403);
  });
});

describe("POST /api/agent/tasks/:id/delegate", () => {
  it("202s with the Kanban reference", async () => {
    const response = await delegateRoute.POST(
      post(`/tasks/${TASK_ID}/delegate`, { agent: "dev" }),
      context,
    );

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ external_ref: `torrelume:${TASK_ID}` });
    expect(delegate).toHaveBeenCalledTimes(1);
    expect(lastLog()).toMatchObject({ route: "agent.tasks.delegate", status: 202 });
  });

  it("502s when Hermes refuses", async () => {
    delegate.mockResolvedValue({
      ok: false,
      kind: "hermes",
      code: "timeout",
      status: null,
      message: "hermes: timed out after 8000ms",
    });

    const response = await delegateRoute.POST(
      post(`/tasks/${TASK_ID}/delegate`, { agent: "dev" }),
      context,
    );

    expect(response.status).toBe(502);
    expect(((await response.json()) as ErrorEnvelope).error.code).toBe("hermes_failed");
  });

  it("403s without agent:act", async () => {
    scopes = ["agent:read"];
    const response = await delegateRoute.POST(
      post(`/tasks/${TASK_ID}/delegate`, { agent: "dev" }),
      context,
    );
    expect(response.status).toBe(403);
    expect(delegate).not.toHaveBeenCalled();
  });
});
