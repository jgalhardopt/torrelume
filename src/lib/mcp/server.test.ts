/**
 * @vitest-environment node
 *
 * The MCP handler against a mocked RPC layer: the protocol handshake, tools/list, every
 * tool's happy path and refusal, the auth, Origin, transport and rate-limit gates, and the rule that
 * the key never reaches a log field, an audit argument or a response. The "security review" blocks
 * at the end are attacks tried in a review, kept as regression tests.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { MandateCapability } from "@/lib/contracts/mandate";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";
import { createRateLimiter } from "@/lib/ratelimit";

import { MCP_LATEST_PROTOCOL_VERSION, RPC_ERROR } from "./protocol";
import type {
  McpAuditArgs,
  McpRpc,
  McpSession,
  McpSessionArgs,
  McpSessionResult,
  McpToolRpcName,
} from "./rpc";
import {
  MCP_AUTH_FAILURES_PER_IP,
  MCP_BLOCKED_IP_PROBES,
  MCP_UNVERIFIED_LOOKUPS,
  MCP_UNVERIFIED_RESERVE,
  MCP_RATE_LIMIT_PER_KEY,
  MCP_RATE_LIMIT_PER_MANDATE,
  MCP_WINDOW_MS,
  cleanIp,
  createMcpGuardState,
  ipBlockedFor,
  isDrainer,
} from "./guard";
import {
  MCP_MAX_BODY_BYTES,
  MCP_MAX_TOOL_TEXT,
  handleMcpPost,
  mcpMethodNotAllowed,
  type McpDeps,
  type McpOutcome,
} from "./server";
import { MCP_TOOLS } from "./tools";

const KEY = generateApiKey();
const KEY_HASH = hashApiKey(KEY);
const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";
const TASK_A = "33333333-3333-4333-8333-333333333333";
const SERIES_A = "44444444-4444-4444-8444-444444444444";

const ALL_CAPS: MandateCapability[] = [
  "project.read",
  "task.read",
  "task.write",
  "note.write",
  "report.write",
  "phase.write",
  "approval.request",
];

function sessionWith(
  capabilities: MandateCapability[],
  overrides: Partial<McpSession> = {},
): McpSession {
  return {
    keyPrefix: KEY.slice(0, 8),
    mandateId: "55555555-5555-4555-8555-555555555555",
    agentId: "66666666-6666-4666-8666-666666666666",
    agentSlug: "builder-1",
    role: "builder",
    capabilities,
    expiresAt: "2026-12-10T00:00:00.000Z",
    projects: [{ id: PROJECT_A, slug: "torrelume", name: "torrelume" }],
    ...overrides,
  };
}

interface Fake {
  rpc: McpRpc;
  sessions: McpSessionArgs[];
  calls: { fn: McpToolRpcName; args: Record<string, unknown> }[];
  audits: McpAuditArgs[];
  /** Answer for every key when set; otherwise valid keys pass and every other key is unknown. */
  sessionOverride: McpSessionResult | null;
  validKeys: Map<string, McpSession>;
  /** What `call` answers; defaults to `{ ok: true, echo: fn }`. */
  answer: (fn: McpToolRpcName, args: Record<string, unknown>) => unknown;
  failAudit: boolean;
  failSession: boolean;
  /** The amounts the agent was told in the last day. */
  shown: readonly number[];
}

function fake(): Fake {
  const state: Fake = {
    sessions: [],
    calls: [],
    audits: [],
    sessionOverride: null,
    validKeys: new Map([[KEY_HASH, sessionWith(ALL_CAPS)]]),
    answer: (fn) => ({ ok: true, echo: fn }),
    failAudit: false,
    failSession: false,
    shown: [],
    rpc: {
      session: async (args) => {
        state.sessions.push(args);
        if (state.failSession) throw new Error("db down");
        if (state.sessionOverride !== null) return state.sessionOverride;
        const session = state.validKeys.get(args.keyHash);
        return session === undefined ? { ok: false, reason: "unknown_key" } : { ok: true, session };
      },
      call: async (fn, args) => {
        state.calls.push({ fn, args: args as Record<string, unknown> });
        return state.answer(fn, args as Record<string, unknown>);
      },
      shownAmounts: async () => state.shown,
      audit: async (args) => {
        if (state.failAudit) throw new Error("db down");
        state.audits.push(args);
      },
    },
  };
  return state;
}

let state: Fake;
let deps: McpDeps;
let clock: number;

beforeEach(() => {
  state = fake();
  clock = 1_000_000;
  deps = {
    rpc: state.rpc,
    limiter: createRateLimiter(() => clock),
    guard: createMcpGuardState(),
    now: () => clock,
    version: "0.1.0",
    allowedOrigins: [],
  };
});

const HEADERS = {
  authorization: `Bearer ${KEY}`,
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

function request(body: unknown, headers: Record<string, string | null> = {}): Request {
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...HEADERS, ...headers })) {
    if (value !== null) merged[name] = value;
  }
  return new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: merged,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function post(
  body: unknown,
  headers: Record<string, string | null> = {},
): Promise<McpOutcome> {
  return handleMcpPost(deps, request(body, headers));
}

async function bodyOf(outcome: McpOutcome): Promise<Record<string, unknown>> {
  return (await outcome.response.json()) as Record<string, unknown>;
}

function call(name: string, args: unknown, id: number | string = 7) {
  return { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } };
}

interface ToolResultBody {
  content: { type: string; text: string }[];
  structuredContent: Record<string, unknown>;
  isError: boolean;
}

async function toolResult(outcome: McpOutcome): Promise<ToolResultBody> {
  const body = await bodyOf(outcome);
  expect(body.error).toBeUndefined();
  return body.result as ToolResultBody;
}

/* -------------------------------------------------------------------------- */

describe("lifecycle", () => {
  it("initialize echoes a supported version, declares tools and names the caller", async () => {
    const outcome = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "claude-code", version: "2" },
      },
    });
    expect(outcome.response.status).toBe(200);
    expect(outcome.response.headers.get("content-type")).toContain("application/json");
    const body = await bodyOf(outcome);
    expect(body).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "torrelume", version: "0.1.0" },
      },
    });
    const instructions = (body.result as { instructions: string }).instructions;
    expect(instructions).toContain("agent:builder-1");
    expect(instructions).toContain(PROJECT_A);
    // initialize is audited as allowed; it has no mcp-session-id (stateless).
    expect(state.sessions[0]).toMatchObject({ action: "mcp.initialize", auditAllowed: true });
    expect(outcome.response.headers.get("mcp-session-id")).toBeNull();
  });

  it("answers an unknown version with the latest one it supports", async () => {
    const outcome = await post({
      jsonrpc: "2.0",
      id: "a",
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {} },
    });
    expect(((await bodyOf(outcome)).result as { protocolVersion: string }).protocolVersion).toBe(
      MCP_LATEST_PROTOCOL_VERSION,
    );
  });

  it("initialize without protocolVersion is invalid params", async () => {
    const body = await bodyOf(
      await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    );
    expect(body.error).toMatchObject({ code: RPC_ERROR.invalidParams });
  });

  it("notifications/initialized is 202 with no body, and still needs a live mandate", async () => {
    const outcome = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(outcome.response.status).toBe(202);
    expect(await outcome.response.text()).toBe("");
    expect(state.sessions[0]).toMatchObject({ action: "mcp.notification", auditAllowed: false });

    state.sessionOverride = { ok: false, reason: "mandate_paused" };
    expect(
      (await post({ jsonrpc: "2.0", method: "notifications/initialized" })).response.status,
    ).toBe(403);
  });

  it("ping answers an empty result and is not audited as allowed", async () => {
    const body = await bodyOf(await post({ jsonrpc: "2.0", id: 2, method: "ping" }));
    expect(body).toEqual({ jsonrpc: "2.0", id: 2, result: {} });
    expect(state.sessions[0]).toMatchObject({ action: "mcp.ping", auditAllowed: false });
  });

  it("a client's JSON-RPC response is accepted with 202", async () => {
    expect((await post({ jsonrpc: "2.0", id: 9, result: {} })).response.status).toBe(202);
  });

  it("an unknown method is method-not-found", async () => {
    const body = await bodyOf(await post({ jsonrpc: "2.0", id: 3, method: "resources/list" }));
    expect(body.error).toMatchObject({ code: RPC_ERROR.methodNotFound });
  });

  it("GET and DELETE answer 405 with Allow: POST", async () => {
    const outcome = mcpMethodNotAllowed(new Request("http://localhost/api/mcp"));
    expect(outcome.response.status).toBe(405);
    expect(outcome.response.headers.get("allow")).toBe("POST");
    expect(await bodyOf(outcome)).toMatchObject({ error: { code: RPC_ERROR.transport } });
  });
});

describe("tools/list", () => {
  it("lists all eight tools with object input schemas for a full mandate", async () => {
    const body = await bodyOf(await post({ jsonrpc: "2.0", id: 4, method: "tools/list" }));
    const tools = (
      body.result as { tools: { name: string; inputSchema: Record<string, unknown> }[] }
    ).tools;
    expect(tools.map((tool) => tool.name)).toEqual([
      "project_get",
      "task_list",
      "task_create",
      "task_update",
      "task_comment",
      "report_attach",
      "phase_set",
      "approval_request",
    ]);
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema).not.toHaveProperty("$schema");
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
    expect(state.sessions[0]).toMatchObject({ action: "mcp.tools_list", auditAllowed: true });
  });

  it("shows only the tools the mandate holds a capability for", async () => {
    state.sessionOverride = { ok: true, session: sessionWith(["project.read", "task.read"]) };
    const body = await bodyOf(await post({ jsonrpc: "2.0", id: 4, method: "tools/list" }));
    expect((body.result as { tools: { name: string }[] }).tools.map((tool) => tool.name)).toEqual([
      "project_get",
      "task_list",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Each tool: happy path, RPC refusal, capability refusal, invalid input      */
/* -------------------------------------------------------------------------- */

const CASES: {
  name: string;
  rpc: McpToolRpcName;
  args: Record<string, unknown>;
  expectArgs: Record<string, unknown>;
  invalid: Record<string, unknown>;
}[] = [
  {
    name: "project_get",
    rpc: "agent_project_get",
    args: { project_id: PROJECT_A },
    expectArgs: { p_project_id: PROJECT_A },
    invalid: { project_id: "torrelume" },
  },
  {
    name: "task_list",
    rpc: "agent_task_list",
    args: { project_id: PROJECT_A, status: ["todo"], detail: true, limit: 5 },
    expectArgs: { p_project_id: PROJECT_A, p_status: ["todo"], p_detail: true, p_limit: 5 },
    invalid: { project_id: PROJECT_A, detail: true, limit: 50 },
  },
  {
    name: "task_create",
    rpc: "agent_task_create",
    args: {
      project_id: PROJECT_A,
      title: "  Build it  ",
      priority: "high",
      idempotency_key: "k-0000001",
    },
    expectArgs: {
      p_project_id: PROJECT_A,
      p_title: "Build it",
      p_priority: "high",
      p_idempotency_key: "k-0000001",
    },
    invalid: { project_id: PROJECT_A, title: "x".repeat(201) },
  },
  {
    name: "task_update",
    rpc: "agent_task_update",
    args: { task_id: TASK_A, status: "in_progress", deadline_at: null },
    expectArgs: { p_task_id: TASK_A, p_patch: { status: "in_progress", deadline_at: null } },
    invalid: { task_id: TASK_A, status: "inbox" },
  },
  {
    name: "task_comment",
    rpc: "agent_task_comment",
    args: { task_id: TASK_A, body_md: "Schema done; next: tests." },
    expectArgs: { p_task_id: TASK_A, p_body_md: "Schema done; next: tests." },
    invalid: { task_id: TASK_A, body_md: "   " },
  },
  {
    name: "report_attach",
    rpc: "agent_attach_report",
    args: { project_id: PROJECT_A, title: "Review", body_md: "# v2", series_id: SERIES_A },
    expectArgs: {
      p_project_id: PROJECT_A,
      p_title: "Review",
      p_body_md: "# v2",
      p_series_id: SERIES_A,
    },
    invalid: { project_id: PROJECT_A, title: "Review", body_md: "x".repeat(200_001) },
  },
  {
    name: "phase_set",
    rpc: "agent_set_phase",
    args: { project_id: PROJECT_A, phase: "review", evidence_url: "https://github.com/x/y/pull/1" },
    expectArgs: {
      p_project_id: PROJECT_A,
      p_phase: "review",
      p_evidence_url: "https://github.com/x/y/pull/1",
    },
    invalid: { project_id: PROJECT_A, phase: "review", evidence_url: "http://example.com/x" },
  },
  {
    name: "approval_request",
    rpc: "agent_request_approval",
    args: {
      project_id: PROJECT_A,
      question: "Ship 046?",
      options: ["sim", "não"],
      task_id: TASK_A,
    },
    expectArgs: {
      p_project_id: PROJECT_A,
      p_question: "Ship 046?",
      p_options: ["sim", "não"],
      p_task_id: TASK_A,
    },
    invalid: { project_id: PROJECT_A, question: "Ship?", options: ["a", "a"] },
  },
];

describe.each(CASES)("tool $name", ({ name, rpc, args, expectArgs, invalid }) => {
  const tool = MCP_TOOLS.find((candidate) => candidate.name === name);

  it("calls its RPC with the key hash and returns structured content", async () => {
    const result = await toolResult(await post(call(name, args)));
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toEqual({ echo: rpc });
    expect(JSON.parse(result.content[0]?.text ?? "")).toEqual({ echo: rpc });
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]?.fn).toBe(rpc);
    expect(state.calls[0]?.args).toMatchObject({ p_key_hash: KEY_HASH, ...expectArgs });
    expect(state.calls[0]?.args.p_request_id).toEqual(expect.any(String));
    // Allowed calls are audited by the RPC itself, not twice by the route.
    expect(state.audits).toHaveLength(0);
    expect(state.sessions[0]).toMatchObject({
      action: "mcp.tools_call",
      tool: name,
      auditAllowed: false,
    });
  });

  it("turns an RPC refusal into isError with the reason", async () => {
    state.answer = () => ({ ok: false, reason: "project_not_in_mandate" });
    const result = await toolResult(await post(call(name, args)));
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ ok: false, reason: "project_not_in_mandate" });
    expect(result.content[0]?.text).toContain("project_not_in_mandate");
  });

  it("refuses without its capability before calling anything, and audits it", async () => {
    const without = ALL_CAPS.filter((cap) => cap !== tool?.capability);
    state.sessionOverride = { ok: true, session: sessionWith(without) };
    const result = await toolResult(await post(call(name, args)));
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ reason: "capability_missing" });
    expect(state.calls).toHaveLength(0);
    expect(state.audits).toEqual([
      expect.objectContaining({ action: tool?.action, reason: "capability_missing" }),
    ]);
  });

  it("refuses invalid arguments as a tool error with issues, audited without values", async () => {
    const result = await toolResult(await post(call(name, invalid)));
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ reason: "invalid_input" });
    expect(result.structuredContent.issues).toEqual(expect.arrayContaining([expect.anything()]));
    expect(state.calls).toHaveLength(0);
    expect(state.audits[0]).toMatchObject({ action: tool?.action, reason: "invalid_input" });
    expect(JSON.stringify(state.audits[0]?.metadata)).not.toContain("xxxxxxxx");
  });
});

describe("an agent that was told a project's money (ADR-0032 D5a)", () => {
  const comment = async (body_md: string) =>
    bodyOf(await post(call("task_comment", { task_id: TASK_A, body_md })));

  it("repeats none of it in what others read, and the refusal does not quote it", async () => {
    state.shown = [48_213.77];
    const refused = await comment("Falta receber 48.213,77 €.");
    expect((refused.result as ToolResultBody).structuredContent).toMatchObject({
      ok: false,
      reason: "amount_outside_money",
    });
    expect(state.calls).toEqual([]);
    expect(state.audits).toMatchObject([{ reason: "amount_outside_money" }]);
    expect(JSON.stringify([refused, state.audits])).not.toMatch(/48.?213/);
    await comment("Falta receber a segunda parte.");
    expect(state.calls).toHaveLength(1);
  });

  it("does not write when what it was told cannot be looked up", async () => {
    state.rpc.shownAmounts = () => Promise.reject(new Error("db down"));
    expect((await comment("Olá")).error).toBeDefined();
    expect(state.calls).toEqual([]);
  });
});

describe("tools/call edge cases", () => {
  it("an unknown tool is a JSON-RPC invalid-params error, audited", async () => {
    const body = await bodyOf(await post(call("task_delete", { task_id: TASK_A })));
    expect(body.error).toMatchObject({ code: RPC_ERROR.invalidParams });
    expect(state.audits).toEqual([
      expect.objectContaining({
        action: "mcp.tools_call",
        reason: "unknown_tool",
        metadata: { tool: "task_delete" },
      }),
    ]);
  });

  it("unknown argument keys are refused (strict schemas)", async () => {
    const result = await toolResult(
      await post(call("task_update", { task_id: TASK_A, project_id: PROJECT_B })),
    );
    expect(result.structuredContent).toMatchObject({ reason: "invalid_input" });
    expect(state.calls).toHaveLength(0);
  });

  it("task_update needs at least one field", async () => {
    const result = await toolResult(await post(call("task_update", { task_id: TASK_A })));
    expect(result.structuredContent).toMatchObject({ reason: "invalid_input" });
  });

  it("missing params.name is invalid params", async () => {
    const body = await bodyOf(
      await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {} }),
    );
    expect(body.error).toMatchObject({ code: RPC_ERROR.invalidParams });
  });

  it("an RPC failure is a JSON-RPC internal error with no detail, and is audited", async () => {
    state.answer = () => {
      throw new Error(`supabase rpc failed with ${KEY_HASH}`);
    };
    const outcome = await post(call("task_list", { project_id: PROJECT_A }));
    expect(outcome.response.status).toBe(500);
    const text = JSON.stringify(await bodyOf(outcome));
    expect(text).toContain('"message":"Internal error"');
    expect(text).not.toContain(KEY_HASH);
    expect(state.audits[0]).toMatchObject({ reason: "internal_error" });
  });

  it("an RPC answer of the wrong shape is an internal error", async () => {
    state.answer = () => ({ unexpected: true });
    expect((await post(call("task_list", { project_id: PROJECT_A }))).response.status).toBe(500);
  });

  it("a refusal that cannot be audited is not answered as a refusal (fails closed)", async () => {
    state.failAudit = true;
    const body = await bodyOf(await post(call("task_delete", {})));
    expect(body.error).toMatchObject({ code: RPC_ERROR.internalError });
  });

  it("a very large result text is cut with a note, the structured content is kept", async () => {
    state.answer = () => ({ ok: true, blob: "x".repeat(MCP_MAX_TOOL_TEXT + 10) });
    const result = await toolResult(await post(call("project_get", {})));
    expect(result.content[0]?.text).toContain("[truncated:");
    expect(result.content[0]?.text.length).toBeLessThan(MCP_MAX_TOOL_TEXT + 200);
    expect((result.structuredContent.blob as string).length).toBe(MCP_MAX_TOOL_TEXT + 10);
  });
});

/* -------------------------------------------------------------------------- */
/* Gates                                                                      */
/* -------------------------------------------------------------------------- */

describe("auth", () => {
  it.each([
    ["no header", null],
    ["not bearer", `Basic ${KEY}`],
    ["not a gsk_ key", "Bearer sk-1234567890"],
    ["truncated key", `Bearer ${KEY.slice(0, 20)}`],
  ])("%s → 401 without touching the database", async (_label, header) => {
    const outcome = await post(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { authorization: header },
    );
    expect(outcome.response.status).toBe(401);
    expect(outcome.response.headers.get("www-authenticate")).toContain("Bearer");
    expect(await bodyOf(outcome)).toMatchObject({ error: { code: RPC_ERROR.unauthorized } });
    expect(state.sessions).toHaveLength(0);
  });

  it.each([
    ["unknown_key", 401, RPC_ERROR.unauthorized],
    ["key_revoked", 401, RPC_ERROR.unauthorized],
    // A key "Parar tudo" suspended is refused exactly like a revoked one.
    ["key_suspended", 401, RPC_ERROR.unauthorized],
    ["no_mandate", 403, RPC_ERROR.forbidden],
    ["mandate_paused", 403, RPC_ERROR.forbidden],
    ["mandate_expired", 403, RPC_ERROR.forbidden],
    ["mandate_revoked", 403, RPC_ERROR.forbidden],
    ["agent_inactive", 403, RPC_ERROR.forbidden],
  ])("session refusal %s → %i", async (reason, status, code) => {
    state.sessionOverride = { ok: false, reason };
    const outcome = await post(call("task_list", { project_id: PROJECT_A }, 11));
    expect(outcome.response.status).toBe(status);
    expect(await bodyOf(outcome)).toMatchObject({ id: 11, error: { code, data: { reason } } });
    expect(state.calls).toHaveLength(0);
    // The session RPC audits the refusal itself; it was told which tool was asked for.
    expect(state.sessions[0]).toMatchObject({
      keyHash: KEY_HASH,
      action: "mcp.tools_call",
      tool: "task_list",
    });
  });

  it("an old global key is refused with a message that says why", async () => {
    state.sessionOverride = { ok: false, reason: "no_mandate" };
    const body = await bodyOf(
      await post({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      }),
    );
    expect((body.error as { message: string }).message).toContain("mandate keys only");
  });

  it("a database failure during the key check is a 500 internal error", async () => {
    state.failSession = true;
    const outcome = await post({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect(outcome.response.status).toBe(500);
  });
});

describe("transport gates", () => {
  it("refuses any browser Origin with 403 before anything else", async () => {
    const outcome = await post(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { origin: "https://evil.example" },
    );
    expect(outcome.response.status).toBe(403);
    expect(await bodyOf(outcome)).toMatchObject({ error: { code: RPC_ERROR.forbidden } });
    expect(state.sessions).toHaveLength(0);
  });

  it("refuses Origin: null too", async () => {
    expect(
      (await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "null" })).response.status,
    ).toBe(403);
  });

  it("lets an explicitly allowed origin through", async () => {
    deps.allowedOrigins = ["https://control.example"];
    expect(
      (await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://control.example" }))
        .response.status,
    ).toBe(200);
  });

  it("415 for a non-JSON body type, 406 for an Accept that rules JSON out", async () => {
    expect((await post("{}", { "content-type": "text/plain" })).response.status).toBe(415);
    expect(
      (await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { accept: "text/event-stream" }))
        .response.status,
    ).toBe(406);
    expect(
      (await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { accept: null })).response.status,
    ).toBe(200);
    expect(
      (await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { accept: "*/*" })).response.status,
    ).toBe(200);
  });

  it("400 for an unsupported MCP-Protocol-Version header; supported ones pass", async () => {
    expect(
      (
        await post(
          { jsonrpc: "2.0", id: 1, method: "ping" },
          { "mcp-protocol-version": "1999-01-01" },
        )
      ).response.status,
    ).toBe(400);
    expect(
      (
        await post(
          { jsonrpc: "2.0", id: 1, method: "ping" },
          { "mcp-protocol-version": "2025-06-18" },
        )
      ).response.status,
    ).toBe(200);
  });

  it("parse error, batch and malformed messages are 400", async () => {
    expect(await bodyOf(await post("{not json"))).toMatchObject({
      error: { code: RPC_ERROR.parseError },
    });
    expect(await bodyOf(await post([{ jsonrpc: "2.0", id: 1, method: "ping" }]))).toMatchObject({
      error: { code: RPC_ERROR.invalidRequest },
    });
    expect(await bodyOf(await post({ jsonrpc: "1.0", id: 5, method: "ping" }))).toMatchObject({
      id: 5,
      error: { code: RPC_ERROR.invalidRequest },
    });
    expect((await post({ jsonrpc: "2.0", id: null, method: "ping" })).response.status).toBe(400);
  });

  it("413 over the body cap", async () => {
    const big = JSON.stringify(call("report_attach", { body_md: "x".repeat(MCP_MAX_BODY_BYTES) }));
    expect((await post(big)).response.status).toBe(413);
  });
});

describe("rate limits (verified callers: per key and per mandate)", () => {
  const ping = (id: number | string) => ({ jsonrpc: "2.0", id, method: "ping" });

  it("the 121st call of a key in a minute is 429, cut before the database, audited once with the verified identity", async () => {
    // The session reports a prefix different from the presented one: the audit row must carry the
    // database's, never what the caller sent.
    state.validKeys.set(KEY_HASH, sessionWith(ALL_CAPS, { keyPrefix: "gsk_VRFY" }));
    for (let i = 0; i < MCP_RATE_LIMIT_PER_KEY.limit; i++) {
      expect((await post(ping(i))).response.status).toBe(200);
    }
    const limited = await post(ping("x"));
    expect(limited.response.status).toBe(429);
    expect(Number(limited.response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await bodyOf(limited)).toMatchObject({ error: { code: RPC_ERROR.rateLimited } });
    await post(ping("y"));
    expect(state.audits).toEqual([
      expect.objectContaining({
        action: "mcp.request",
        reason: "rate_limited",
        keyPrefix: "gsk_VRFY",
        mandateId: "55555555-5555-4555-8555-555555555555",
      }),
    ]);
    expect(state.sessions).toHaveLength(MCP_RATE_LIMIT_PER_KEY.limit);

    clock += MCP_WINDOW_MS + 1;
    expect((await post(ping("z"))).response.status).toBe(200);
  });

  it("another key is not affected by one key's limit", async () => {
    for (let i = 0; i <= MCP_RATE_LIMIT_PER_KEY.limit; i++) await post(ping(i));
    const other = generateApiKey();
    state.validKeys.set(hashApiKey(other), sessionWith(ALL_CAPS, { mandateId: "m-2" }));
    expect((await post(ping(1), { authorization: `Bearer ${other}` })).response.status).toBe(200);
  });

  it("keys of one mandate share the per-mandate limit", async () => {
    const keys = [generateApiKey(), generateApiKey(), generateApiKey()];
    for (const key of keys)
      state.validKeys.set(hashApiKey(key), sessionWith(ALL_CAPS, { mandateId: "m-shared" }));
    let ok = 0;
    for (let i = 0; i < MCP_RATE_LIMIT_PER_MANDATE.limit + 30; i++) {
      const key = keys[i % keys.length] ?? "";
      if ((await post(ping(i), { authorization: `Bearer ${key}` })).response.status === 200) ok++;
    }
    expect(ok).toBe(MCP_RATE_LIMIT_PER_MANDATE.limit);
  });

  it("verified callers are never limited by their source IP", async () => {
    const ip = { "x-forwarded-for": "100.64.0.20" };
    const keys = [generateApiKey(), generateApiKey(), generateApiKey()];
    keys.forEach((key, n) =>
      state.validKeys.set(hashApiKey(key), sessionWith(ALL_CAPS, { mandateId: `m-${n}` })),
    );
    let statuses = new Set<number>();
    for (let i = 0; i < 330; i++) {
      const key = keys[i % keys.length] ?? "";
      statuses = statuses.add(
        (await post(ping(i), { ...ip, authorization: `Bearer ${key}` })).response.status,
      );
    }
    expect([...statuses]).toEqual([200]);
  });
});

describe("rate limits (failing callers: per source IP)", () => {
  const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
  const bad = (ip: string) => ({
    "x-forwarded-for": ip,
    authorization: `Bearer ${generateApiKey()}`,
  });
  /** n made-up keys from one IP, 100 ms apart: under the shared lookup budget, inside one window. */
  async function flood(ip: string, n: number): Promise<number[]> {
    const statuses: number[] = [];
    for (let i = 0; i < n; i++) {
      clock += 100;
      statuses.push((await post(ping, bad(ip))).response.status);
    }
    return statuses;
  }
  const withKey = (ip: string, key: string) => ({
    "x-forwarded-for": ip,
    authorization: `Bearer ${key}`,
  });

  it("300 bad keys from one IP block its failures, not a valid key from the same IP", async () => {
    expect(new Set(await flood("198.51.100.5", MCP_AUTH_FAILURES_PER_IP.limit))).toEqual(
      new Set([401]),
    );
    expect(await flood("198.51.100.5", 1)).toEqual([429]);
    expect((await post(ping, { "x-forwarded-for": "198.51.100.5" })).response.status).toBe(200);
    expect(await flood("198.51.100.6", 1)).toEqual([401]); // another address is untouched
  });

  it("missing and malformed keys are charged too", async () => {
    for (let i = 0; i < MCP_AUTH_FAILURES_PER_IP.limit; i++) {
      await post(ping, {
        "x-forwarded-for": "198.51.100.7",
        authorization: i % 2 ? null : "Bearer nope",
      });
    }
    const limited = await post(ping, { "x-forwarded-for": "198.51.100.7", authorization: null });
    expect(limited.response.status).toBe(429);
    expect(state.sessions).toHaveLength(0);
  });

  it("from a blocked IP, a key that already failed never reaches the database again", async () => {
    const revoked = generateApiKey();
    const ip = "198.51.100.8";
    await flood(ip, MCP_AUTH_FAILURES_PER_IP.limit + 1);
    const before = state.sessions.length;
    expect((await post(ping, withKey(ip, revoked))).response.status).toBe(429);
    expect(state.sessions.length).toBe(before + 1); // checked once (a probe): it might have been valid
    clock += 1_000; // the probe bucket refills; still refused, without a lookup
    expect((await post(ping, withKey(ip, revoked))).response.status).toBe(429);
    expect(state.sessions.length).toBe(before + 1);
  });

  it("a key verified earlier (within 24 h) works at once from a blocked IP, probes or not", async () => {
    const ip = "198.51.100.30";
    expect((await post(ping, withKey(ip, KEY))).response.status).toBe(200);
    clock += 2 * 60 * 60 * 1000; // two hours: out of the 60 s cache, inside the 24 h set
    await flood(ip, MCP_AUTH_FAILURES_PER_IP.limit + 1);
    for (let i = 0; i < 10; i++) await post(ping, bad(ip)); // the probe bucket is empty now
    expect((await post(ping, bad(ip))).response.status).toBe(429);
    expect((await post(ping, withKey(ip, KEY))).response.status).toBe(200);

    clock += 25 * 60 * 60 * 1000; // more than 24 h since it last passed: no longer known good
    await flood(ip, MCP_AUTH_FAILURES_PER_IP.limit + 1);
    for (let i = 0; i < 10; i++) await post(ping, bad(ip));
    expect((await post(ping, withKey(ip, KEY))).response.status).toBe(429);
  });

  it("a never-seen valid key from a blocked IP gets through within the IP's probe bucket", async () => {
    const ip = "198.51.100.31";
    const fresh = generateApiKey();
    state.validKeys.set(hashApiKey(fresh), sessionWith(ALL_CAPS, { mandateId: "m-fresh" }));
    await flood(ip, MCP_AUTH_FAILURES_PER_IP.limit + 1);
    const before = state.sessions.length;
    // Burst of 5 at one instant: 4 made-up keys and the valid one all reach the database.
    for (let i = 0; i < MCP_BLOCKED_IP_PROBES.burst - 1; i++) {
      expect((await post(ping, bad(ip))).response.status).toBe(429);
    }
    expect((await post(ping, withKey(ip, fresh))).response.status).toBe(200);
    expect(state.sessions.length).toBe(before + MCP_BLOCKED_IP_PROBES.burst);
    // The bucket is empty: the next never-seen key is refused without a lookup...
    const other = generateApiKey();
    state.validKeys.set(hashApiKey(other), sessionWith(ALL_CAPS, { mandateId: "m-other" }));
    expect((await post(ping, withKey(ip, other))).response.status).toBe(429);
    expect(state.sessions.length).toBe(before + MCP_BLOCKED_IP_PROBES.burst);
    // ...and gets in 200 ms later (5 per second).
    clock += 200;
    expect((await post(ping, withKey(ip, other))).response.status).toBe(200);
  });

  it("the global lookup budget holds across IPs: 15/s shared plus a 5/s reserve for clean IPs", async () => {
    expect((await post(ping)).response.status).toBe(200); // KEY becomes known good
    clock += 1_000; // both buckets are full again
    const before = state.sessions.length;
    const statuses: number[] = [];
    const total = MCP_UNVERIFIED_LOOKUPS.burst + MCP_UNVERIFIED_RESERVE.burst;
    for (let i = 0; i < total + 5; i++) {
      statuses.push((await post(ping, bad(`100.73.0.${i}`))).response.status);
    }
    // All clean addresses: the shared part, then the reserve, then busy.
    expect(statuses.filter((status) => status === 401)).toHaveLength(total);
    expect(statuses.filter((status) => status === 429)).toHaveLength(5);
    expect(state.sessions.length - before).toBe(total);
    // A known-good key is not held up by the spent budget.
    expect((await post(ping)).response.status).toBe(200);
    // A second later both have refilled.
    clock += 1_000;
    expect((await post(ping, bad("198.51.100.131"))).response.status).toBe(401);
  });

  it("one IP flooding fresh keys is blocked within the burst, and a clean IP's new valid key still gets in", async () => {
    const flooder = "198.51.100.141";
    const fresh = generateApiKey();
    state.validKeys.set(hashApiKey(fresh), sessionWith(ALL_CAPS, { mandateId: "m-clean" }));
    const before = state.sessions.length;
    // Everything at one instant: the flooder takes the shared part, then every refusal (busy
    // included) is charged to it until its failure budget is gone.
    const reasons: string[] = [];
    for (let i = 0; i < MCP_AUTH_FAILURES_PER_IP.limit + 20; i++) {
      const body = await bodyOf(await post(ping, bad(flooder)));
      reasons.push(((body.error as { data?: { reason?: string } }).data?.reason ?? "") as string);
    }
    expect(state.sessions.length - before).toBe(MCP_UNVERIFIED_LOOKUPS.burst); // the shared part only
    expect(reasons.filter((reason) => reason === "busy").length).toBeGreaterThan(200);
    expect(ipBlockedFor(deps.guard, flooder, clock)).toBeGreaterThan(0); // blocked within the burst
    expect(reasons.slice(-20).every((reason) => reason === "rate_limited")).toBe(true);
    // A clean address's never-seen valid key, same instant, shared part spent: the reserve.
    expect(
      (await post(ping, { "x-forwarded-for": "198.51.100.142", authorization: `Bearer ${fresh}` }))
        .response.status,
    ).toBe(200);
  });

  it("the reserve is not for an IP with a recent failure", async () => {
    const dirty = "198.51.100.151";
    const fresh = generateApiKey();
    state.validKeys.set(hashApiKey(fresh), sessionWith(ALL_CAPS, { mandateId: "m-dirty" }));
    expect((await post(ping, bad(dirty))).response.status).toBe(401); // one failure, 10 min memory
    clock += 1_000;
    // Spend the shared part from fifteen other clean addresses.
    for (let i = 0; i < MCP_UNVERIFIED_LOOKUPS.burst; i++) await post(ping, bad(`100.75.1.${i}`));
    // The dirty address's valid key: shared part spent, no reserve for it.
    const refused = await post(ping, {
      "x-forwarded-for": dirty,
      authorization: `Bearer ${fresh}`,
    });
    expect(refused.response.status).toBe(429);
    expect(await bodyOf(refused)).toMatchObject({ error: { data: { reason: "busy" } } });
    // Ten minutes after its last failure it is clean again (and the buckets have refilled anyway).
    clock += 10 * 60 * 1000;
    expect(
      (await post(ping, { "x-forwarded-for": dirty, authorization: `Bearer ${fresh}` })).response
        .status,
    ).toBe(200);
  });

  it("a clean IP that meets a pool someone else drained stays clean and keeps the reserve", async () => {
    const x = "198.51.100.161";
    const fresh = generateApiKey();
    state.validKeys.set(hashApiKey(fresh), sessionWith(ALL_CAPS, { mandateId: "m-x" }));
    // At one instant: a flooder takes the whole shared part (and is blocked), five clean IPs the reserve.
    for (let i = 0; i < MCP_AUTH_FAILURES_PER_IP.limit + 20; i++)
      await post(ping, bad("198.51.100.169"));
    expect(ipBlockedFor(deps.guard, "198.51.100.169", clock)).toBeGreaterThan(0); // the flooder is blocked
    for (let i = 0; i < MCP_UNVERIFIED_RESERVE.burst; i++) await post(ping, bad(`100.76.1.${i}`));
    // x meets the exhausted pool: busy, not its fault.
    for (let i = 0; i < 3; i++) {
      const refused = await post(ping, bad(x));
      expect(refused.response.status).toBe(429);
      expect(await bodyOf(refused)).toMatchObject({ error: { data: { reason: "busy" } } });
    }
    expect(cleanIp(deps.guard, x, clock)).toBe(true);
    expect(isDrainer(deps.guard, x, clock)).toBe(false);
    // 200 ms later: the shared part refilled 3 tokens, taken by three other clean IPs; the reserve 1.
    clock += 200;
    for (let i = 0; i < 3; i++) await post(ping, bad(`100.76.2.${i}`));
    expect(deps.guard.lookups?.tokens ?? 0).toBeLessThan(1); // the shared part is empty again
    expect(
      (await post(ping, { "x-forwarded-for": x, authorization: `Bearer ${fresh}` })).response
        .status,
    ).toBe(200);
    expect(deps.guard.reserve?.at).toBe(clock); // so it came from the reserve
  });

  it("an IP that drains the pool with valid new keys is a drainer: its busy counts and it turns dirty", async () => {
    const d = "198.51.100.171";
    const keys = Array.from({ length: MCP_UNVERIFIED_LOOKUPS.burst + 5 }, () => generateApiKey());
    keys.forEach((key, n) =>
      state.validKeys.set(hashApiKey(key), sessionWith(ALL_CAPS, { mandateId: `m-d${n}` })),
    );
    const statuses: number[] = [];
    for (const key of keys) {
      statuses.push(
        (await post(ping, { "x-forwarded-for": d, authorization: `Bearer ${key}` })).response
          .status,
      );
    }
    // 15 shared tokens (all valid, no failed check), then busy: a drainer gets no reserve.
    expect(statuses.filter((status) => status === 200)).toHaveLength(MCP_UNVERIFIED_LOOKUPS.burst);
    expect(isDrainer(deps.guard, d, clock)).toBe(true);
    expect(cleanIp(deps.guard, d, clock)).toBe(false); // its busy replies were charged
  });

  it("uses the rightmost X-Forwarded-For hop (tailscale serve sets it; a spoofed first hop changes nothing)", async () => {
    for (let i = 0; i < MCP_AUTH_FAILURES_PER_IP.limit; i++) {
      clock += 100;
      await post(ping, { ...bad("x"), "x-forwarded-for": `10.0.${i % 250}.1, 198.51.100.9` });
    }
    clock += 100;
    expect(
      (await post(ping, { ...bad("x"), "x-forwarded-for": "203.0.113.7, 198.51.100.9" })).response
        .status,
    ).toBe(429);
  });
});

/* -------------------------------------------------------------------------- */
/* Security review: regression tests                                          */
/* -------------------------------------------------------------------------- */

describe("security review: streamed body cap", () => {
  function streamed(chunks: number, chunkBytes: number, headers: Record<string, string> = {}) {
    let pulled = 0;
    let sent = 0;
    const chunk = new Uint8Array(chunkBytes).fill(32);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ < chunks) {
          pulled += chunk.byteLength;
          controller.enqueue(chunk);
        } else controller.close();
      },
    });
    const req = new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: { ...HEADERS, ...headers },
      body,
      duplex: "half",
    } as RequestInit);
    return { req, pulled: () => pulled };
  }

  it("a chunked 64 MiB body is cut off just past the cap, not read in full", async () => {
    const { req, pulled } = streamed(64, 1024 * 1024);
    const outcome = await handleMcpPost(deps, req);
    expect(outcome.response.status).toBe(413);
    expect(pulled()).toBeLessThanOrEqual(MCP_MAX_BODY_BYTES + 2 * 1024 * 1024);
    expect(pulled()).toBeLessThan(64 * 1024 * 1024);
  });

  it("a declared Content-Length over the cap is refused before reading anything", async () => {
    const { req, pulled } = streamed(64, 1024 * 1024, {
      "content-length": String(64 * 1024 * 1024),
    });
    const outcome = await handleMcpPost(deps, req);
    expect(outcome.response.status).toBe(413);
    expect(pulled()).toBeLessThanOrEqual(1024 * 1024);
  });

  it("a small streamed body is read normally", async () => {
    const text = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = new TextEncoder().encode(text);
        controller.enqueue(bytes.slice(0, 10));
        controller.enqueue(bytes.slice(10));
        controller.close();
      },
    });
    const req = new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: HEADERS,
      body,
      duplex: "half",
    } as RequestInit);
    expect((await handleMcpPost(deps, req)).response.status).toBe(200);
  });

  it("invalid UTF-8 is a 400, not silently replaced", async () => {
    const req = new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: HEADERS,
      body: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
    });
    expect((await handleMcpPost(deps, req)).response.status).toBe(400);
  });
});

describe("security review: audit rows for callers without a valid key", () => {
  const ping = { jsonrpc: "2.0", id: 1, method: "ping" };

  it("50 unknown keys from one IP write one row at once, the rest folded into the next window's row", async () => {
    const ip = { "x-forwarded-for": "198.51.100.101" };
    for (let i = 0; i < 50; i++) {
      clock += 100; // under the shared lookup budget (15/s)
      await post(ping, { ...ip, authorization: `Bearer ${generateApiKey()}` });
    }
    expect(state.audits).toEqual([
      expect.objectContaining({
        action: "mcp.auth",
        reason: "auth_failed",
        keyPrefix: null,
        mandateId: null,
        ip: "198.51.100.101",
        metadata: expect.objectContaining({ count: 1, reasons: { unknown_key: 1 } }),
      }),
    ]);

    // Next window: the sweep at the start of the next request writes the 49 folded failures; this
    // request's own failure waits for the window after (still one row per IP per minute).
    clock += MCP_WINDOW_MS;
    await post(ping, { ...ip, authorization: null });
    expect(state.audits).toHaveLength(2);
    expect(state.audits[1]?.metadata).toMatchObject({ count: 49, reasons: { unknown_key: 49 } });

    clock += MCP_WINDOW_MS;
    await post(ping);
    expect(state.audits).toHaveLength(3);
    expect(state.audits[2]?.metadata).toMatchObject({ count: 1, reasons: { missing_key: 1 } });
  });

  it("an IP's leftover count is flushed by the next request from anyone once its window closes", async () => {
    for (let i = 0; i < 5; i++) {
      await post(ping, { "x-forwarded-for": "198.51.100.102", authorization: "Bearer not-a-key" });
    }
    expect(state.audits).toHaveLength(1);
    clock += MCP_WINDOW_MS;
    expect((await post(ping)).response.status).toBe(200); // a valid caller, another address
    expect(state.audits).toHaveLength(2);
    expect(state.audits[1]).toMatchObject({
      ip: "198.51.100.102",
      metadata: { count: 4, reasons: { malformed_key: 4 } },
    });
  });

  it("never puts a presented, unverified prefix anywhere in an audit argument", async () => {
    const presented: string[] = [];
    for (let i = 0; i < 20; i++) {
      const key = generateApiKey();
      presented.push(key.slice(0, 8));
      await post(ping, { "x-forwarded-for": `100.72.1.${i}`, authorization: `Bearer ${key}` });
    }
    const text = JSON.stringify(state.audits);
    for (const prefix of presented) expect(text).not.toContain(prefix);
    expect(state.audits.every((row) => row.keyPrefix === null)).toBe(true);
  });

  it("a revoked key is not aggregated: the database wrote its row", async () => {
    state.sessionOverride = { ok: false, reason: "key_revoked" };
    expect((await post(ping)).response.status).toBe(401);
    expect(state.audits).toHaveLength(0);
  });
});

describe("security review: audit gaps", () => {
  it("an unknown method writes method_not_found", async () => {
    const body = await bodyOf(await post({ jsonrpc: "2.0", id: 1, method: "resources/list" }));
    expect(body.error).toMatchObject({ code: RPC_ERROR.methodNotFound });
    expect(state.audits).toEqual([
      expect.objectContaining({
        action: "mcp.request",
        reason: "method_not_found",
        metadata: { method: "resources/list" },
      }),
    ]);
  });

  it("tools/call with non-object arguments writes invalid_params", async () => {
    const body = await bodyOf(
      await post({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "task_list", arguments: [1] },
      }),
    );
    expect(body.error).toMatchObject({ code: RPC_ERROR.invalidParams });
    expect(state.audits).toEqual([
      expect.objectContaining({
        action: "mcp.tools_call",
        reason: "invalid_params",
        metadata: { tool: "task_list" },
      }),
    ]);
    expect(state.calls).toHaveLength(0);
  });

  it("initialize without a protocol version writes the refusal, never an allowed row", async () => {
    const body = await bodyOf(
      await post({ jsonrpc: "2.0", id: 3, method: "initialize", params: {} }),
    );
    expect(body.error).toMatchObject({ code: RPC_ERROR.invalidParams });
    expect(state.sessions[0]).toMatchObject({ action: "mcp.initialize", auditAllowed: false });
    expect(state.audits).toEqual([
      expect.objectContaining({ action: "mcp.initialize", reason: "invalid_params" }),
    ]);
  });

  it("a tools/call sent as a notification runs nothing (202)", async () => {
    const outcome = await post({
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "task_create", arguments: { project_id: PROJECT_A, title: "x" } },
    });
    expect(outcome.response.status).toBe(202);
    expect(state.calls).toHaveLength(0);
  });
});

describe("security review: hostile JSON", () => {
  it("__proto__ in params does not smuggle a tool call", async () => {
    const raw = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"__proto__":{"name":"task_list","arguments":{"project_id":"${PROJECT_A}"}}}}`;
    const body = await bodyOf(await post(raw));
    expect(body.error).toMatchObject({ code: RPC_ERROR.invalidParams });
    expect(state.calls).toHaveLength(0);
  });

  it("__proto__ in arguments is an unknown key, refused", async () => {
    const raw = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"task_update","arguments":{"task_id":"${TASK_A}","__proto__":{"status":"done"}}}}`;
    const result = await toolResult(await post(raw));
    expect(result.structuredContent).toMatchObject({ reason: "invalid_input" });
    expect(state.calls).toHaveLength(0);
  });

  it("deeply nested JSON inside the cap does not crash the handler", async () => {
    const depth = 400_000;
    const raw = `{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":${"[".repeat(depth)}${"]".repeat(depth)}}}`;
    expect([200, 400]).toContain((await post(raw)).response.status);
  });
});

describe("security review: agents do not page Alex (route side)", () => {
  it.each(["task_create", "task_update"])(
    "%s with priority urgent → urgent_not_allowed, audited, no RPC",
    async (name) => {
      const args =
        name === "task_create"
          ? { project_id: PROJECT_A, title: "x", priority: "urgent" }
          : { task_id: TASK_A, priority: "urgent" };
      const result = await toolResult(await post(call(name, args)));
      expect(result.structuredContent).toMatchObject({ ok: false, reason: "urgent_not_allowed" });
      expect(state.calls).toHaveLength(0);
      expect(state.audits).toEqual([expect.objectContaining({ reason: "urgent_not_allowed" })]);
    },
  );

  it("the published priority enum has no urgent; approval_request has no priority at all", async () => {
    const body = await bodyOf(await post({ jsonrpc: "2.0", id: 4, method: "tools/list" }));
    const tools = (
      body.result as {
        tools: { name: string; inputSchema: { properties: Record<string, { enum?: string[] }> } }[];
      }
    ).tools;
    const byName = new Map(tools.map((tool) => [tool.name, tool.inputSchema.properties]));
    expect(byName.get("task_create")?.priority?.enum).toEqual(["high", "medium", "low"]);
    expect(byName.get("task_update")?.priority?.enum).toEqual(["high", "medium", "low"]);
    expect(byName.get("approval_request")).not.toHaveProperty("priority");
    const refused = await toolResult(
      await post(
        call("approval_request", { project_id: PROJECT_A, question: "Pode?", priority: "urgent" }),
      ),
    );
    expect(refused.structuredContent).toMatchObject({ reason: "invalid_input" });
  });
});
