/**
 * `POST /api/mcp` — the torrelume MCP server (ADR-0021 D2/D6, docs/02 §7).
 *
 * Streamable HTTP in stateless mode: every POST carries one JSON-RPC message and gets one JSON
 * answer (or 202 for a notification). The order of the gates is deliberate, cheapest and least
 * revealing first, and nothing touches the database before the key is well formed and under its
 * rate limit:
 *
 *   Origin → Content-Type → Accept → MCP-Protocol-Version → bearer format → (key not known good:
 *   blocked-IP probe bucket, global lookup budget) → (verified key: per key, per mandate) → body
 *   (1 MiB, streamed) → JSON-RPC shape
 *   → agent_mcp_session (the mandate) → method → tool.
 *
 * Who is throttled and what reaches the audit log around the key check lives in ./guard.ts.
 *
 * Errors, consistently:
 *   - the request could not be run (transport, auth, protocol, unknown method or tool, server
 *     failure) → a JSON-RPC error, with the HTTP status that says why;
 *   - the tool ran and said no (mandate refusal, invalid arguments, not found) → a tool result with
 *     `isError: true` and `structuredContent: { ok: false, reason, message }`, so the model can
 *     read it and correct itself (spec 2025-11-25, tools §error handling).
 *
 * The plaintext key never leaves this module's first lines: it is hashed, its 8-character prefix
 * (the one `api_keys.key_prefix` already shows) is kept for rate-limit audit rows, and neither the
 * key nor the hash is ever logged or echoed.
 */
import { interpolate } from "@/i18n/core";
import { NextResponse } from "next/server";
import type { z } from "zod";

import { hashApiKey } from "@/lib/crypto/hash";
import { isApiKeyFormat, parseBearerToken } from "@/lib/crypto/tokens";
import type { Json } from "@/lib/db/types";
import { namesShownAmount } from "@/lib/money/amounts";
import { retryAfterSeconds, type RateLimiter } from "@/lib/ratelimit";
import { clientIp } from "@/lib/security/client-ip";
import { readCappedBody } from "@/lib/security/read-body";

import {
  MCP_RATE_LIMIT_PER_KEY,
  MCP_RATE_LIMIT_PER_MANDATE,
  chargeFailure,
  chargeVerified,
  dueAuthFailureRows,
  freshVerified,
  ipBlockedFor,
  noteFailedKey,
  rateLimitAuditDue,
  recordUnverifiedFailure,
  rememberVerified,
  admitUnverified,
  busyCountsAgainst,
  knownGood,
  type AuthFailureRow,
  type McpGuardState,
  type UnverifiedFailure,
  type VerifiedKey,
} from "./guard";

import {
  MCP_PROTOCOL_VERSIONS,
  RPC_ERROR,
  acceptsJson,
  isJsonContentType,
  isSupportedProtocolVersion,
  negotiateProtocolVersion,
  parseIncoming,
  rpcError,
  rpcResult,
  type JsonRpcId,
  type JsonRpcResponse,
} from "./protocol";
import { toolRpcResultSchema, type McpRpc, type McpSession, type McpSessionAction } from "./rpc";
import type { McpCalendar } from "./calendar-tools";
import { MCP_TOOLS_BY_NAME, toolsFor } from "./tools";

/* -------------------------------------------------------------------------- */
/* Limits                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * 1 MiB, not docs/02's general 64 KB: report_attach carries up to 200 000 characters of Markdown,
 * which is up to ~800 KB of UTF-8. Every field is still capped by its own schema.
 */
export const MCP_MAX_BODY_BYTES = 1024 * 1024;
/** The text block of a tool result; the RPCs already cap lists and bodies well under this. */
export const MCP_MAX_TOOL_TEXT = 200_000;

export const MCP_SERVER_NAME = "torrelume";

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

export interface McpDeps {
  rpc: McpRpc;
  limiter: RateLimiter;
  /** Verified keys, failed keys, failing IPs, aggregated audit windows (./guard.ts). */
  guard: McpGuardState;
  now: () => number;
  version: string;
  /** Browser origins allowed to call (none in production: no browser client exists). */
  allowedOrigins: readonly string[];
  /** The calendar service for the calendar tools; absent = those tools fail closed. */
  calendar?: McpCalendar;
}

/** One structured line per request (src/lib/log.ts redacts anything key-like on top of this). */
export interface McpLog {
  route: "mcp";
  status: number;
  rpc_method: string | null;
  tool: string | null;
  mandate_id: string | null;
  agent: string | null;
  /** `ok`, `tool_error`, `rpc_error`, `refused` (auth/transport) or `notification`. */
  outcome: string;
  reason: string | null;
  rpc_error: number | null;
  request_id: string;
}

export interface McpOutcome {
  response: NextResponse;
  log: McpLog;
}

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The caller's `X-Request-Id` when well formed, else a fresh uuid. Shared with /api/hooks/claude-code. */
export function requestIdFrom(request: Request): string {
  const header = request.headers.get("x-request-id");
  return header !== null && REQUEST_ID_RE.test(header) ? header : crypto.randomUUID();
}

function baseLog(requestId: string): McpLog {
  return {
    route: "mcp",
    status: 0,
    rpc_method: null,
    tool: null,
    mandate_id: null,
    agent: null,
    outcome: "refused",
    reason: null,
    rpc_error: null,
    request_id: requestId,
  };
}

function json(body: JsonRpcResponse, status: number, headers?: Record<string, string>) {
  return NextResponse.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
}

function refuse(
  log: McpLog,
  status: number,
  code: number,
  message: string,
  options: { id?: JsonRpcId | null; reason?: string; headers?: Record<string, string> } = {},
): McpOutcome {
  log.status = status;
  log.outcome = "refused";
  log.rpc_error = code;
  log.reason = options.reason ?? null;
  return {
    response: json(
      rpcError(
        options.id ?? null,
        code,
        message,
        options.reason === undefined ? undefined : { reason: options.reason },
      ),
      status,
      options.headers,
    ),
    log,
  };
}

/** 405 for GET (no server stream) and DELETE (no session): the stateless answer the spec allows. */
export function mcpMethodNotAllowed(request: Request): McpOutcome {
  const log = baseLog(requestIdFrom(request));
  return refuse(log, 405, RPC_ERROR.transport, "Method not allowed: this server is POST-only", {
    headers: { allow: "POST" },
  });
}

function sessionAction(method: string | null, kind: "request" | "notification" | "response") {
  if (kind !== "request") return "mcp.notification" satisfies McpSessionAction;
  switch (method) {
    case "initialize":
      return "mcp.initialize" satisfies McpSessionAction;
    case "tools/list":
      return "mcp.tools_list" satisfies McpSessionAction;
    case "tools/call":
      return "mcp.tools_call" satisfies McpSessionAction;
    case "ping":
      return "mcp.ping" satisfies McpSessionAction;
    default:
      return "mcp.request" satisfies McpSessionAction;
  }
}

/** Tool names as the audit row may carry them: the catalogue's shape, else nothing. */
function safeToolName(value: unknown): string | null {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : null;
}

/* -------------------------------------------------------------------------- */
/* Tool results                                                               */
/* -------------------------------------------------------------------------- */

const REASON_MESSAGES: Record<string, string> = {
  capability_missing: "This mandate does not hold the capability this tool needs.",
  project_not_in_mandate: "That project is not in this mandate (or does not exist).",
  task_not_in_mandate: "That task is not in a project of this mandate (or does not exist).",
  task_not_in_project: "That task is not in the given project.",
  parent_not_in_project: "The parent task is not in the given project.",
  series_not_in_project: "That report series is not in the given project (or does not exist).",
  task_is_hitl: interpolate("That task waits on {owner} (HITL); only their decision changes it."),
  task_archived: "That task is archived and read-only.",
  unknown_assignee: "No active agent has that slug.",
  idempotency_conflict: "That idempotency_key was already used with a different input.",
  urgent_not_allowed: interpolate(
    "Agents cannot set priority urgent; use high, or approval_request for {owner}.",
  ),
  too_many_open_approvals: interpolate(
    "This mandate already has 3 approvals waiting on {owner}; wait for an answer.",
  ),
  rate_task_create: "This mandate created 20 tasks in the last hour; wait before creating more.",
  not_task_owner:
    "Only tasks you created or are assigned to can be edited or blocked on an approval; comment instead.",
  priority_lower_not_allowed: "Only the agent that created a task may lower its priority.",
  awaiting_approval: interpolate(
    "This task waits on a pending approval; its status changes after {owner} answers.",
  ),
  reopen_not_allowed: "Someone else closed this task; only they can change its status.",
  parent_is_hitl: interpolate("A task waiting on {owner} (HITL) cannot have sub-tasks."),
  external_ref_taken: "That external_ref is on a task of somebody else; use your own reference.",
  invalid_input: "The arguments do not match the tool's input schema.",
  amount_outside_money:
    "This text contains an amount from a project's Money, and people without that right may read it. Leave the figure out.",
  mandate_paused: "This mandate is paused.",
  mandate_expired: "This mandate has expired.",
  mandate_revoked: "This mandate is revoked.",
  key_revoked: "This key is revoked.",
  key_suspended: interpolate("This key is suspended (kill switch); {owner} resumes it."),
  agent_inactive: "The agent this mandate belongs to is inactive.",
  // Calendar tools.
  invalid_event: "The event breaks a rule (see issues): times, reminder or a field.",
  event_not_found: "No calendar event has that id.",
  event_cancelled: "That event is cancelled; create a new one instead.",
  event_conflict: "The event changed meanwhile; read it again (calendar_list) and retry.",
};

function reasonMessage(reason: string): string {
  return REASON_MESSAGES[reason] ?? `Refused: ${reason}.`;
}

interface ToolResult {
  content: { type: "text"; text: string }[];
  structuredContent: Record<string, unknown>;
  isError: boolean;
}

function textFor(value: Record<string, unknown>): string {
  const text = JSON.stringify(value);
  if (text.length <= MCP_MAX_TOOL_TEXT) return text;
  return `${text.slice(0, MCP_MAX_TOOL_TEXT)}\n[truncated: ${text.length - MCP_MAX_TOOL_TEXT} more characters; narrow the request (limit, task_ids, detail: false)]`;
}

function toolSuccess(data: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: "text", text: textFor(data) }],
    structuredContent: data,
    isError: false,
  };
}

function toolRefusal(reason: string, extra: Record<string, unknown> = {}): ToolResult {
  const message = reasonMessage(reason);
  const structured = { ok: false, reason, message, ...extra };
  return {
    content: [{ type: "text", text: `${message} (${reason})${issuesText(extra)}` }],
    structuredContent: structured,
    isError: true,
  };
}

function issuesText(extra: Record<string, unknown>): string {
  const issues = extra.issues;
  if (!Array.isArray(issues) || issues.length === 0) return "";
  return `\n${(issues as { path: string; message: string }[])
    .map((issue) => `- ${issue.path || "(root)"}: ${issue.message}`)
    .join("\n")}`;
}

function zodIssues(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.slice(0, 20).map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                */
/* -------------------------------------------------------------------------- */

export async function handleMcpPost(deps: McpDeps, request: Request): Promise<McpOutcome> {
  const requestId = requestIdFrom(request);
  const log = baseLog(requestId);

  // 1. Origin (transports §security: refuse an invalid Origin with 403, DNS-rebinding guard). CLI
  //    clients send none; a browser always does, and no browser client is allowed by default.
  const origin = request.headers.get("origin");
  if (origin !== null && !deps.allowedOrigins.includes(origin)) {
    return refuse(log, 403, RPC_ERROR.forbidden, "Origin not allowed", { reason: "origin" });
  }

  // 2–4. What the client sends and accepts, and which protocol revision it speaks.
  if (!isJsonContentType(request.headers.get("content-type"))) {
    return refuse(log, 415, RPC_ERROR.transport, "Content-Type must be application/json");
  }
  if (!acceptsJson(request.headers.get("accept"))) {
    return refuse(log, 406, RPC_ERROR.transport, "This server answers application/json only");
  }
  const headerVersion = request.headers.get("mcp-protocol-version");
  if (headerVersion !== null && !isSupportedProtocolVersion(headerVersion)) {
    return refuse(
      log,
      400,
      RPC_ERROR.transport,
      `Unsupported MCP-Protocol-Version; supported: ${MCP_PROTOCOL_VERSIONS.join(", ")}`,
    );
  }

  // 5. Bearer format. Nothing about the key is checked against the database yet.
  const now = deps.now();
  const ip = clientIp(request);
  await flushAuthFailureRows(deps, now, requestId);
  const rawKey = parseBearerToken(request.headers.get("authorization"));
  if (rawKey === null || !isApiKeyFormat(rawKey)) {
    const reason = rawKey === null ? "missing_key" : "malformed_key";
    return failedCheck(deps, log, { ip, now, requestId, reason, unverified: reason, id: null });
  }
  const keyHash = hashApiKey(rawKey);

  // 6. Before the database. A key verified in this minute is charged per key and per mandate
  //    (never per IP). Any other key that is not known good (passed within 24 h) needs admission:
  //    from a blocked IP only within its probe bucket, and always within the global lookup budget.
  const cached = freshVerified(deps.guard, keyHash, now);
  if (cached === null && !knownGood(deps.guard, keyHash, now)) {
    const admission = admitUnverified(deps.guard, ip, keyHash, now);
    if (admission !== "ok") {
      return failedCheck(deps, log, {
        ip,
        now,
        requestId,
        reason: admission,
        unverified: admission,
        id: null,
      });
    }
  }
  if (cached !== null) {
    const hit = chargeVerified(deps.limiter, keyHash, cached);
    if (!hit.ok) return rateLimited(deps, log, keyHash, cached, hit.retryAfterMs, requestId, null);
  }

  // 7. The body.
  const raw = await readCappedBody(request, MCP_MAX_BODY_BYTES);
  if (raw === "too_large") {
    return refuse(log, 413, RPC_ERROR.transport, `Body over ${MCP_MAX_BODY_BYTES} bytes`);
  }
  if (raw === "unreadable") {
    return refuse(log, 400, RPC_ERROR.parseError, "Could not read the request body");
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return refuse(log, 400, RPC_ERROR.parseError, "Parse error: body is not valid JSON");
  }
  const parsed = parseIncoming(parsedJson);
  if (!parsed.ok) {
    return refuse(log, 400, RPC_ERROR.invalidRequest, parsed.message, { id: parsed.id });
  }
  const message = parsed.message;
  const method = message.kind === "response" ? null : message.method;
  const toolName =
    message.kind === "request" && message.method === "tools/call"
      ? safeToolName(message.params.name)
      : null;
  const id = message.kind === "request" ? message.id : null;
  log.rpc_method = method;
  log.tool = toolName;

  // 8. The mandate. Every request, notifications included: the endpoint is closed to anyone else.
  //    initialize leaves an `allowed` row only when it is well formed (otherwise it is refused below).
  const auditAllowed =
    message.kind === "request" &&
    (method === "tools/list" ||
      (method === "initialize" && typeof message.params.protocolVersion === "string"));
  let session: McpSession;
  try {
    const checked = await deps.rpc.session({
      keyHash,
      action: sessionAction(method, message.kind),
      auditAllowed,
      tool: toolName,
      requestId,
      ip,
    });
    if (!checked.ok) {
      noteFailedKey(deps.guard, keyHash, now);
      return failedCheck(deps, log, {
        ip,
        now,
        requestId,
        reason: checked.reason,
        // The database audited a key it knows; an unknown one is only counted here.
        unverified: checked.reason === "unknown_key" ? "unknown_key" : null,
        id,
      });
    }
    session = checked.session;
  } catch {
    return internalError(log, id);
  }
  const identity = {
    keyPrefix: session.keyPrefix,
    mandateId: session.mandateId,
    agentId: session.agentId,
  };
  rememberVerified(deps.guard, keyHash, identity, now);
  if (cached === null) {
    // First request of this key in the window: charged now, after the check that verified it.
    const verified: VerifiedKey = { ...identity, at: now };
    const hit = chargeVerified(deps.limiter, keyHash, verified);
    if (!hit.ok) return rateLimited(deps, log, keyHash, verified, hit.retryAfterMs, requestId, id);
  }
  log.mandate_id = session.mandateId;
  log.agent = session.agentSlug;

  // 9. Notifications (notifications/initialized and any other) and stray responses: 202, no body.
  if (message.kind !== "request") {
    log.status = 202;
    log.outcome = "notification";
    return { response: new NextResponse(null, { status: 202 }), log };
  }

  const answer = await dispatch(deps, session, keyHash, requestId, message, log);
  log.status = 200;
  if (answer.error !== undefined) {
    log.outcome = "rpc_error";
    log.rpc_error = answer.error.code;
    if (answer.error.code === RPC_ERROR.internalError) log.status = 500;
  }
  return { response: json(answer, log.status), log };
}

function internalError(log: McpLog, id: JsonRpcId | null): McpOutcome {
  log.status = 500;
  log.outcome = "rpc_error";
  log.rpc_error = RPC_ERROR.internalError;
  log.reason = "internal_error";
  return { response: json(rpcError(id, RPC_ERROR.internalError, "Internal error"), 500), log };
}

/**
 * A failed key check (missing, malformed, unknown, revoked, refused). Charged to the source IP only;
 * once the IP's budget is spent the answer is 429. Unverified failures go into the per-IP aggregate
 * audit row (./guard.ts); a key the database knows was already audited by agent_mcp_session.
 */
async function failedCheck(
  deps: McpDeps,
  log: McpLog,
  args: {
    ip: string | null;
    now: number;
    requestId: string;
    reason: string;
    unverified: UnverifiedFailure | null;
    id: JsonRpcId | null;
  },
): Promise<McpOutcome> {
  if (args.unverified !== null) {
    const row = recordUnverifiedFailure(deps.guard, args.ip, args.unverified, args.now);
    if (row !== null) await writeAuthFailureRow(deps, row, args.requestId);
  }
  // A `busy` (shared lookup budget spent) is charged to the IP only when the IP is already dirty or
  // drained the pool itself: the flooder is blocked within its
  // burst, a clean address that met an exhausted pool stays clean and keeps the reserve.
  if (args.reason === "busy" && !busyCountsAgainst(deps.guard, args.ip, args.now)) {
    return refuse(log, 429, RPC_ERROR.rateLimited, "Too many unverified keys right now; retry", {
      id: args.id,
      reason: "busy",
      headers: { "retry-after": "1" },
    });
  }
  const hit = chargeFailure(deps.limiter, deps.guard, args.ip, args.now);
  if (args.reason === "busy" && hit.ok) {
    return refuse(log, 429, RPC_ERROR.rateLimited, "Too many unverified keys right now; retry", {
      id: args.id,
      reason: "busy",
      headers: { "retry-after": "1" },
    });
  }
  if (!hit.ok || args.reason === "blocked") {
    return refuse(log, 429, RPC_ERROR.rateLimited, "Too many failed key checks from this address", {
      id: args.id,
      reason: args.reason === "blocked" ? "blocked" : "rate_limited",
      headers: {
        "retry-after": String(
          retryAfterSeconds(
            Math.max(hit.retryAfterMs, ipBlockedFor(deps.guard, args.ip, args.now)),
          ),
        ),
      },
    });
  }

  if (args.reason === "missing_key" || args.reason === "malformed_key") {
    return refuse(log, 401, RPC_ERROR.unauthorized, "Missing or malformed torrelume key", {
      reason: args.reason,
      headers: { "www-authenticate": 'Bearer realm="torrelume-mcp"' },
    });
  }
  // A suspended key is refused exactly like a revoked one.
  const unauthenticated =
    args.reason === "unknown_key" ||
    args.reason === "key_revoked" ||
    args.reason === "key_suspended";
  return refuse(
    log,
    unauthenticated ? 401 : 403,
    unauthenticated ? RPC_ERROR.unauthorized : RPC_ERROR.forbidden,
    args.reason === "no_mandate"
      ? "This key has no mandate; the MCP server accepts mandate keys only"
      : reasonMessage(args.reason),
    {
      id: args.id,
      reason: args.reason,
      ...(unauthenticated
        ? { headers: { "www-authenticate": 'Bearer realm="torrelume-mcp"' } }
        : {}),
    },
  );
}

/** A verified key over its per-key or per-mandate limit: 429, audited once per key per window. */
async function rateLimited(
  deps: McpDeps,
  log: McpLog,
  keyHash: string,
  identity: VerifiedKey,
  retryAfterMs: number,
  requestId: string,
  id: JsonRpcId | null,
): Promise<McpOutcome> {
  log.mandate_id = identity.mandateId;
  if (rateLimitAuditDue(deps.guard, keyHash, deps.now())) {
    try {
      await deps.rpc.audit({
        action: "mcp.request",
        reason: "rate_limited",
        requestId,
        // Verified in this window by agent_mcp_session (guard.freshVerified), never a presented one.
        keyPrefix: identity.keyPrefix,
        mandateId: identity.mandateId,
        agentId: identity.agentId,
        projectId: null,
        resource: `mandate:${identity.mandateId}`,
        ip: null,
        metadata: {
          per_key: MCP_RATE_LIMIT_PER_KEY.limit,
          per_mandate: MCP_RATE_LIMIT_PER_MANDATE.limit,
          window_ms: MCP_RATE_LIMIT_PER_KEY.windowMs,
        },
      });
    } catch {
      /* The 429 stands either way; the app log line records it. */
    }
  }
  return refuse(log, 429, RPC_ERROR.rateLimited, "Too many requests", {
    id,
    reason: "rate_limited",
    headers: { "retry-after": String(retryAfterSeconds(retryAfterMs)) },
  });
}

/** The per-IP aggregate row: no key prefix, no mandate (nobody is verified), the count and reasons. */
async function writeAuthFailureRow(
  deps: McpDeps,
  row: AuthFailureRow,
  requestId: string,
): Promise<void> {
  try {
    await deps.rpc.audit({
      action: "mcp.auth",
      reason: "auth_failed",
      requestId,
      keyPrefix: null,
      mandateId: null,
      agentId: null,
      projectId: null,
      resource: null,
      ip: row.ip,
      metadata: row.metadata,
    });
  } catch {
    /* Best effort: these callers have no identity; the app log line still records the request. */
  }
}

/** The sweep: rows owed by IPs whose aggregate window closed since their last row. */
async function flushAuthFailureRows(deps: McpDeps, now: number, requestId: string): Promise<void> {
  for (const row of dueAuthFailureRows(deps.guard, now)) {
    await writeAuthFailureRow(deps, row, requestId);
  }
}

/* -------------------------------------------------------------------------- */
/* Methods                                                                    */
/* -------------------------------------------------------------------------- */

async function dispatch(
  deps: McpDeps,
  session: McpSession,
  keyHash: string,
  requestId: string,
  message: { id: JsonRpcId; method: string; params: Record<string, unknown> },
  log: McpLog,
): Promise<JsonRpcResponse> {
  const { id, method, params } = message;
  switch (method) {
    case "initialize": {
      const requested = params.protocolVersion;
      if (typeof requested !== "string") {
        return refusedRequest(deps, session, requestId, id, {
          action: "mcp.initialize",
          reason: "invalid_params",
          metadata: {},
          code: RPC_ERROR.invalidParams,
          message: "initialize needs params.protocolVersion",
          log,
        });
      }
      log.outcome = "ok";
      return rpcResult(id, {
        protocolVersion: negotiateProtocolVersion(requested),
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: MCP_SERVER_NAME,
          title: interpolate("{app} control room"),
          version: deps.version,
        },
        instructions: instructionsFor(session),
      });
    }
    case "ping":
      log.outcome = "ok";
      return rpcResult(id, {});
    case "tools/list":
      log.outcome = "ok";
      return rpcResult(id, { tools: toolsFor(session.capabilities) });
    case "tools/call":
      return callTool(deps, session, keyHash, requestId, id, params, log);
    default:
      return refusedRequest(deps, session, requestId, id, {
        action: "mcp.request",
        reason: "method_not_found",
        metadata: {
          method: /^[A-Za-z0-9/_.-]{1,64}$/.test(method) ? method : "(not a method name)",
        },
        code: RPC_ERROR.methodNotFound,
        message: `Method not found: ${method.slice(0, 64)}`,
        log,
      });
  }
}

/** A request the route refuses itself after the key passed: audited first (fails closed). */
async function refusedRequest(
  deps: McpDeps,
  session: McpSession,
  requestId: string,
  id: JsonRpcId,
  args: {
    action: string;
    reason: string;
    metadata: Record<string, Json>;
    code: number;
    message: string;
    log: McpLog;
  },
): Promise<JsonRpcResponse> {
  const audited = await auditRefusal(deps, {
    action: args.action,
    reason: args.reason,
    requestId,
    keyPrefix: session.keyPrefix,
    mandateId: session.mandateId,
    agentId: session.agentId,
    projectId: null,
    resource: null,
    metadata: args.metadata,
  });
  if (!audited) return rpcError(id, RPC_ERROR.internalError, "Internal error");
  args.log.reason = args.reason;
  return rpcError(id, args.code, args.message);
}

function instructionsFor(session: McpSession): string {
  const projects = session.projects
    .slice(0, 20)
    .map((project) => `${project.slug} (${project.id})`)
    .join(", ");
  return [
    interpolate(
      "{app} is the single source of truth for tasks, plans, project phases and reports.",
    ),
    `You are agent:${session.agentSlug}, mandate ${session.mandateId}, expiring ${session.expiresAt}.`,
    `Capabilities: ${session.capabilities.join(", ") || "none"}.`,
    `Projects: ${projects || "none"}${session.projects.length > 20 ? ", …" : ""}.`,
    "Start with project_get. Report progress with task_comment, deliver with task_update (result_md),",
    "put long write-ups in report_attach, and use approval_request only for a decision you cannot",
    "make, then wait: it never decides. Pass idempotency_key on writes you might retry.",
  ].join(" ");
}

async function callTool(
  deps: McpDeps,
  session: McpSession,
  keyHash: string,
  requestId: string,
  id: JsonRpcId,
  params: Record<string, unknown>,
  log: McpLog,
): Promise<JsonRpcResponse> {
  const name = params.name;
  const args = params.arguments;
  if (
    typeof name !== "string" ||
    (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args)))
  ) {
    return refusedRequest(deps, session, requestId, id, {
      action: "mcp.tools_call",
      reason: "invalid_params",
      metadata: { tool: safeToolName(name) ?? "(not a tool name)" },
      code: RPC_ERROR.invalidParams,
      message: "tools/call needs params.name and object params.arguments",
      log,
    });
  }

  const tool = MCP_TOOLS_BY_NAME.get(name);
  const refusalBase = {
    requestId,
    keyPrefix: session.keyPrefix,
    mandateId: session.mandateId,
    agentId: session.agentId,
  };

  if (tool === undefined) {
    const audited = await auditRefusal(deps, {
      ...refusalBase,
      action: "mcp.tools_call",
      reason: "unknown_tool",
      projectId: null,
      resource: null,
      metadata: { tool: safeToolName(name) ?? "(not a tool name)" },
    });
    if (!audited) return rpcError(id, RPC_ERROR.internalError, "Internal error");
    log.reason = "unknown_tool";
    return rpcError(id, RPC_ERROR.invalidParams, `Unknown tool: ${name.slice(0, 64)}`);
  }

  const input = (args ?? {}) as Record<string, unknown>;
  const projectHint =
    typeof input.project_id === "string" && UUID_RE.test(input.project_id)
      ? input.project_id
      : null;

  // The capability first: a call outside the mandate is reported as that, whatever its arguments.
  if (!session.capabilities.includes(tool.capability)) {
    const audited = await auditRefusal(deps, {
      ...refusalBase,
      action: tool.action,
      reason: "capability_missing",
      projectId: projectHint,
      resource: projectHint === null ? null : `project:${projectHint}`,
      metadata: { tool: tool.name, capability: tool.capability },
    });
    if (!audited) return rpcError(id, RPC_ERROR.internalError, "Internal error");
    return toolResult(
      log,
      "capability_missing",
      toolRefusal("capability_missing", { capability: tool.capability }),
      id,
    );
  }

  const early = tool.precheck?.(input) ?? null;
  if (early !== null) {
    const audited = await auditRefusal(deps, {
      ...refusalBase,
      action: tool.action,
      reason: early,
      projectId: projectHint,
      resource: projectHint === null ? null : `project:${projectHint}`,
      metadata: { tool: tool.name },
    });
    if (!audited) return rpcError(id, RPC_ERROR.internalError, "Internal error");
    return toolResult(log, early, toolRefusal(early), id);
  }

  const validated = tool.input.safeParse(input);
  if (!validated.success) {
    const issues = zodIssues(validated.error);
    const audited = await auditRefusal(deps, {
      ...refusalBase,
      action: tool.action,
      reason: "invalid_input",
      projectId: projectHint,
      resource: projectHint === null ? null : `project:${projectHint}`,
      // Paths only: an issue message can quote the value it rejected.
      metadata: {
        tool: tool.name,
        fields: [...new Set(issues.map((issue) => issue.path))].slice(0, 20),
      },
    });
    if (!audited) return rpcError(id, RPC_ERROR.internalError, "Internal error");
    return toolResult(log, "invalid_input", toolRefusal("invalid_input", { issues }), id);
  }

  let raw: unknown;
  try {
    // An agent that was told a project's money repeats none of it here: people without that right read
    // what these tools write. The Agent API has the same check (`refuseShownAmounts`).
    if (
      !tool.annotations.readOnlyHint &&
      namesShownAmount(validated.data, await deps.rpc.shownAmounts(session.agentId))
    ) {
      const audited = await auditRefusal(deps, {
        ...refusalBase,
        action: tool.action,
        reason: "amount_outside_money",
        projectId: projectHint,
        resource: projectHint === null ? null : `project:${projectHint}`,
        metadata: { tool: tool.name },
      });
      if (!audited) return rpcError(id, RPC_ERROR.internalError, "Internal error");
      return toolResult(log, "amount_outside_money", toolRefusal("amount_outside_money"), id);
    }
    raw = await tool.run(validated.data, {
      rpc: deps.rpc,
      keyHash,
      requestId,
      session,
      ...(deps.calendar === undefined ? {} : { calendar: deps.calendar }),
    });
  } catch {
    await auditRefusal(deps, {
      ...refusalBase,
      action: tool.action,
      reason: "internal_error",
      projectId: projectHint,
      resource: null,
      metadata: { tool: tool.name },
    });
    return rpcError(id, RPC_ERROR.internalError, "Internal error");
  }

  const result = toolRpcResultSchema.safeParse(raw);
  if (!result.success) return rpcError(id, RPC_ERROR.internalError, "Internal error");
  if (!result.data.ok) {
    const { reason, issues } = result.data;
    return toolResult(log, reason, toolRefusal(reason, issues === undefined ? {} : { issues }), id);
  }
  const { ok: _ok, ...data } = result.data;
  log.outcome = "ok";
  return rpcResult(id, toolSuccess(data));
}

function toolResult(
  log: McpLog,
  reason: string,
  result: ToolResult,
  id: JsonRpcId,
): JsonRpcResponse {
  log.outcome = "tool_error";
  log.reason = reason;
  return rpcResult(id, result);
}

/** Writes a route-decided refusal through append_audit. False when it could not be written. */
async function auditRefusal(
  deps: McpDeps,
  args: {
    action: string;
    reason: string;
    requestId: string;
    keyPrefix: string | null;
    mandateId: string;
    agentId: string;
    projectId: string | null;
    resource: string | null;
    metadata: Record<string, Json>;
  },
): Promise<boolean> {
  try {
    await deps.rpc.audit({ ...args, ip: null });
    return true;
  } catch {
    return false;
  }
}
