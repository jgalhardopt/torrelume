/**
 * `POST /api/hooks/claude-code` — the Claude Code pack's endpoint (ADR-0021 D2b/D6,
 * docs/02 §8).
 *
 * The pack's command hooks and status line (integrations/claude-code) send one small JSON envelope
 * per call (./envelope.ts) with the session's mandate key. Lifecycle events go to
 * agent_session_event, window samples to agent_record_subscription_sample (061); the database
 * decides and audits everything.
 *
 * Same gates, in the same order and with the same per-key / per-mandate / per-IP-failure budgets as
 * /api/mcp (src/lib/mcp/guard.ts, its own counters here), so nothing touches the database before the
 * key is well formed and under its limit:
 *
 *   Origin → Content-Type → bearer format → (key not known good: the blocked-IP probe bucket and the
 *   global lookup budget) → (verified key: per key, per mandate) → body (64 KiB, streamed) → JSON →
 *   envelope → RPC.
 *
 * The client side fails open (the scripts ignore anything but a clear answer), so every refusal is a
 * plain status + `{ok: false, reason, message}`; only `stop` returns a decision the scripts act on.
 * The plaintext key is hashed in the bearer step and never logged, audited or echoed.
 *
 * One difference from /api/mcp: there the key is checked by its own RPC before the tool runs; here
 * the event RPC checks the key itself (one round trip per hook). So the first request of a key in a
 * window is charged after it ran and answered normally; from then on the key is in the verified
 * cache and over-limit requests are refused before the database.
 */
import { interpolate } from "@/i18n/core";
import { NextResponse } from "next/server";

import { hashApiKey } from "@/lib/crypto/hash";
import { isApiKeyFormat, parseBearerToken } from "@/lib/crypto/tokens";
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
} from "@/lib/mcp/guard";
import { requestIdFrom } from "@/lib/mcp/server";
import { retryAfterSeconds, type RateLimiter } from "@/lib/ratelimit";
import { clientIp } from "@/lib/security/client-ip";
import { readCappedBody } from "@/lib/security/read-body";

import {
  HOOKS_MAX_BODY_BYTES,
  epochToIso,
  hookEnvelopeSchema,
  type HookEnvelope,
} from "./envelope";
import { toHookResult, type ClaudeHooksRpc, type HookIdentity, type HookRpcResult } from "./rpc";

export interface ClaudeHooksDeps {
  rpc: ClaudeHooksRpc;
  limiter: RateLimiter;
  /** Verified keys, failed keys, failing IPs, aggregated audit windows (src/lib/mcp/guard.ts). */
  guard: McpGuardState;
  now: () => number;
  /** Browser origins allowed to call: none (the hooks are shell scripts). */
  allowedOrigins: readonly string[];
}

/** One structured line per request (src/lib/log.ts redacts anything key-like on top of this). */
export interface HookLog {
  route: "hooks.claude_code";
  status: number;
  /** The envelope's event (`event` is the log line's own name, so this field is not called that). */
  hook_event: string | null;
  mandate_id: string | null;
  agent: string | null;
  /** `ok`, `refused` (transport, auth, envelope, the RPC's refusal) or `error`. */
  outcome: "ok" | "refused" | "error";
  reason: string | null;
  request_id: string;
}

export interface HookOutcome {
  response: NextResponse;
  log: HookLog;
}

const MESSAGES: Record<string, string> = {
  origin: "Origin not allowed",
  unsupported_media_type: "Content-Type must be application/json",
  missing_key: "Missing or malformed torrelume key",
  malformed_key: "Missing or malformed torrelume key",
  unknown_key: "Unknown torrelume key",
  key_revoked: "This key is revoked",
  key_suspended: interpolate("This key is suspended (kill switch); {owner} resumes it"),
  no_mandate: "This key has no mandate; the hooks endpoint accepts mandate keys only",
  mandate_paused: "This mandate is paused",
  mandate_expired: "This mandate has expired",
  mandate_revoked: "This mandate is revoked",
  agent_inactive: "The agent this mandate belongs to is inactive",
  blocked: "Too many failed key checks from this address",
  busy: "Too many unverified keys right now; retry",
  rate_limited: "Too many requests",
  body_too_large: `Body over ${HOOKS_MAX_BODY_BYTES} bytes`,
  unreadable_body: "Could not read the request body",
  invalid_json: "Body is not valid JSON",
  invalid_input: "The body does not match the hook envelope",
  project_not_in_mandate: "That project is not in this mandate (or does not exist)",
  task_not_in_mandate: "That task is not in a project of this mandate (or does not exist)",
  meter_not_subscription: "This mandate is not on the subscription meter",
  capability_missing: "This mandate does not hold session.open (add it on the Sentinel page)",
  rate_sessions: "This mandate opened 60 sessions in the last hour",
  internal_error: "Internal error",
};

function messageFor(reason: string): string {
  return MESSAGES[reason] ?? `Refused: ${reason}`;
}

function baseLog(requestId: string): HookLog {
  return {
    route: "hooks.claude_code",
    status: 0,
    hook_event: null,
    mandate_id: null,
    agent: null,
    outcome: "refused",
    reason: null,
    request_id: requestId,
  };
}

function json(body: Record<string, unknown>, status: number, headers?: Record<string, string>) {
  return NextResponse.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
}

function refuse(
  log: HookLog,
  status: number,
  reason: string,
  options: { headers?: Record<string, string>; extra?: Record<string, unknown> } = {},
): HookOutcome {
  log.status = status;
  log.outcome = status >= 500 ? "error" : "refused";
  log.reason = reason;
  return {
    response: json(
      { ok: false, reason, message: messageFor(reason), ...options.extra },
      status,
      options.headers,
    ),
    log,
  };
}

/** 405 for anything but POST. */
export function hooksMethodNotAllowed(request: Request): HookOutcome {
  return refuse(baseLog(requestIdFrom(request)), 405, "method_not_allowed", {
    headers: { allow: "POST" },
  });
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                */
/* -------------------------------------------------------------------------- */

export async function handleClaudeHooksPost(
  deps: ClaudeHooksDeps,
  request: Request,
): Promise<HookOutcome> {
  const requestId = requestIdFrom(request);
  const log = baseLog(requestId);

  // 1. Origin: the hooks are curl in a shell; a browser always sends one, and none is allowed.
  const origin = request.headers.get("origin");
  if (origin !== null && !deps.allowedOrigins.includes(origin)) {
    return refuse(log, 403, "origin");
  }
  // 2. Content-Type.
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json\s*(;.*)?$/i.test(contentType.trim())) {
    return refuse(log, 415, "unsupported_media_type");
  }

  // 3. Bearer format. Nothing about the key is checked against the database yet.
  const now = deps.now();
  const ip = clientIp(request);
  await flushAuthFailureRows(deps, now, requestId);
  const rawKey = parseBearerToken(request.headers.get("authorization"));
  if (rawKey === null || !isApiKeyFormat(rawKey)) {
    const reason = rawKey === null ? "missing_key" : "malformed_key";
    return failedCheck(deps, log, { ip, now, requestId, reason, unverified: reason });
  }
  const keyHash = hashApiKey(rawKey);

  // 4. Before the database: a key not known good passes the blocked-IP probe bucket and the global
  //    lookup budget (src/lib/mcp/guard.ts); a verified key is charged per key and per mandate, never
  //    per IP.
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
      });
    }
  }
  if (cached !== null) {
    log.mandate_id = cached.mandateId;
    const hit = chargeVerified(deps.limiter, keyHash, cached);
    if (!hit.ok) return rateLimited(deps, log, keyHash, cached, hit.retryAfterMs, requestId);
  }

  // 5. The body: ≤ 64 KiB, streamed with a running count.
  const raw = await readCappedBody(request, HOOKS_MAX_BODY_BYTES);
  if (raw === "too_large") return refuse(log, 413, "body_too_large");
  if (raw === "unreadable") return refuse(log, 400, "unreadable_body");
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return refuse(log, 400, "invalid_json");
  }
  const parsed = hookEnvelopeSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return refuse(log, 400, "invalid_input", {
      extra: {
        issues: parsed.error.issues.slice(0, 20).map((issue) => ({
          path: issue.path.map(String).join("."),
          message: issue.message,
        })),
      },
    });
  }
  const envelope = parsed.data;
  log.hook_event = envelope.event;

  // 6. The RPC: key, mandate, event, audit.
  let result: HookRpcResult;
  try {
    result = toHookResult(await callRpc(deps.rpc, envelope, keyHash, requestId, ip));
  } catch {
    return refuse(log, 500, "internal_error");
  }

  if (!result.ok && result.stage === "key") {
    noteFailedKey(deps.guard, keyHash, now);
    return failedCheck(deps, log, {
      ip,
      now,
      requestId,
      reason: result.reason,
      // The database audited a key it knows; an unknown one is only counted here.
      unverified: result.reason === "unknown_key" ? "unknown_key" : null,
    });
  }

  remember(deps, keyHash, result.identity, now, cached === null);
  log.mandate_id = result.identity.mandateId;
  log.agent = result.identity.agentSlug;

  if (!result.ok) return refuse(log, 422, result.reason);

  log.status = 200;
  log.outcome = "ok";
  return { response: json(successBody(envelope, result.data), 200), log };
}

function callRpc(
  rpc: ClaudeHooksRpc,
  envelope: HookEnvelope,
  keyHash: string,
  requestId: string,
  ip: string | null,
): Promise<unknown> {
  if (envelope.event === "subscription_sample") {
    const d = envelope.data;
    return rpc.subscriptionSample({
      keyHash,
      fiveHourPct: d.five_hour_pct ?? null,
      sevenDayPct: d.seven_day_pct ?? null,
      fiveHourResetsAt: d.five_hour_resets_at == null ? null : epochToIso(d.five_hour_resets_at),
      sevenDayResetsAt: d.seven_day_resets_at == null ? null : epochToIso(d.seven_day_resets_at),
      observedAt: epochToIso(d.observed_at),
      requestId,
      ip,
    });
  }

  const base = {
    keyHash,
    sessionId: envelope.session_id,
    projectId: null,
    taskId: null,
    cwdName: null,
    source: null,
    model: null,
    endReason: null,
    todoKind: null,
    stopHookActive: false,
    requestId,
    ip,
  };
  switch (envelope.event) {
    case "session_start":
      return rpc.sessionEvent({
        ...base,
        event: "session_start",
        projectId: envelope.data.project_id ?? null,
        taskId: envelope.data.task_id ?? null,
        cwdName: envelope.data.cwd_name ?? null,
        source: envelope.data.source ?? null,
        model: envelope.data.model ?? null,
      });
    case "session_end":
      return rpc.sessionEvent({
        ...base,
        event: "session_end",
        endReason: envelope.data.reason ?? null,
      });
    case "stop":
      return rpc.sessionEvent({
        ...base,
        event: "stop",
        taskId: envelope.data.task_id,
        stopHookActive: envelope.data.stop_hook_active ?? false,
      });
    case "task_event":
      return rpc.sessionEvent({ ...base, event: "task_event", todoKind: envelope.data.kind });
  }
}

/** What the scripts read back. `stop` is the only answer they act on. */
function successBody(
  envelope: HookEnvelope,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ok: true, event: envelope.event };
  switch (envelope.event) {
    case "session_start": {
      const session = data.session as { id?: unknown } | undefined;
      if (typeof session?.id === "string") out.session_id = session.id;
      break;
    }
    case "stop":
      out.remind = data.remind === true;
      out.task_updated = data.task_updated === true;
      out.reminded_before = data.reminded_before === true;
      break;
    case "subscription_sample":
      out.recorded = data.recorded === true;
      out.duplicate = data.duplicate === true;
      break;
    default:
      break;
  }
  return out;
}

/** A key the database verified: cached for the window; its first request is charged now. */
function remember(
  deps: ClaudeHooksDeps,
  keyHash: string,
  identity: HookIdentity,
  now: number,
  firstInWindow: boolean,
): void {
  const verified = {
    keyPrefix: identity.keyPrefix,
    mandateId: identity.mandateId,
    agentId: identity.agentId,
  };
  rememberVerified(deps.guard, keyHash, verified, now);
  // The request already ran; the charge only fills the window so the next one is limited
  // before the database (see the header).
  if (firstInWindow) chargeVerified(deps.limiter, keyHash, { ...verified, at: now });
}

/* -------------------------------------------------------------------------- */
/* Refusals around the key                                                    */
/* -------------------------------------------------------------------------- */

/**
 * A failed key check (missing, malformed, unknown, revoked or refused). Charged to the source IP
 * only; once its budget is spent the answer is 429. Unverified failures go into the per-IP
 * aggregate audit row; a key the database knows was already audited by the RPC.
 */
async function failedCheck(
  deps: ClaudeHooksDeps,
  log: HookLog,
  args: {
    ip: string | null;
    now: number;
    requestId: string;
    reason: string;
    unverified: UnverifiedFailure | null;
  },
): Promise<HookOutcome> {
  if (args.unverified !== null) {
    const row = recordUnverifiedFailure(deps.guard, args.ip, args.unverified, args.now);
    if (row !== null) await writeAuthFailureRow(deps, row, args.requestId);
  }
  // `busy` (shared lookup budget spent) exactly as
  // /api/mcp: charged to the IP only when it is already dirty or drained the pool itself
  // (busyCountsAgainst), so a flooder is blocked within its burst and loses the reserve, while a
  // clean address that met a pool someone else drained stays clean and keeps it.
  if (args.reason === "busy" && !busyCountsAgainst(deps.guard, args.ip, args.now)) {
    return refuse(log, 429, "busy", { headers: { "retry-after": "1" } });
  }
  const hit = chargeFailure(deps.limiter, deps.guard, args.ip, args.now);
  if (args.reason === "busy" && hit.ok) {
    return refuse(log, 429, "busy", { headers: { "retry-after": "1" } });
  }
  if (!hit.ok || args.reason === "blocked") {
    return refuse(log, 429, args.reason === "blocked" ? "blocked" : "rate_limited", {
      headers: {
        "retry-after": String(
          retryAfterSeconds(
            Math.max(hit.retryAfterMs, ipBlockedFor(deps.guard, args.ip, args.now)),
          ),
        ),
      },
    });
  }
  // A suspended key is refused exactly like a revoked one.
  const unauthenticated = [
    "missing_key",
    "malformed_key",
    "unknown_key",
    "key_revoked",
    "key_suspended",
  ].includes(args.reason);
  return refuse(log, unauthenticated ? 401 : 403, args.reason, {
    ...(unauthenticated
      ? { headers: { "www-authenticate": 'Bearer realm="torrelume-hooks"' } }
      : {}),
  });
}

/** A verified key over its limit: 429, audited once per key per window. */
async function rateLimited(
  deps: ClaudeHooksDeps,
  log: HookLog,
  keyHash: string,
  identity: VerifiedKey,
  retryAfterMs: number,
  requestId: string,
): Promise<HookOutcome> {
  if (rateLimitAuditDue(deps.guard, keyHash, deps.now())) {
    try {
      await deps.rpc.audit({
        action: "hooks.request",
        reason: "rate_limited",
        requestId,
        keyPrefix: identity.keyPrefix,
        mandateId: identity.mandateId,
        agentId: identity.agentId,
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
  return refuse(log, 429, "rate_limited", {
    headers: { "retry-after": String(retryAfterSeconds(retryAfterMs)) },
  });
}

/** The per-IP aggregate row: no key prefix, no mandate (nobody is verified), the count and reasons. */
async function writeAuthFailureRow(
  deps: ClaudeHooksDeps,
  row: AuthFailureRow,
  requestId: string,
): Promise<void> {
  try {
    await deps.rpc.audit({
      action: "hooks.auth",
      reason: "auth_failed",
      requestId,
      keyPrefix: null,
      mandateId: null,
      agentId: null,
      resource: null,
      ip: row.ip,
      metadata: row.metadata,
    });
  } catch {
    /* Best effort: these callers have no identity; the app log line still records the request. */
  }
}

async function flushAuthFailureRows(
  deps: ClaudeHooksDeps,
  now: number,
  requestId: string,
): Promise<void> {
  for (const row of dueAuthFailureRows(deps.guard, now)) {
    await writeAuthFailureRow(deps, row, requestId);
  }
}
