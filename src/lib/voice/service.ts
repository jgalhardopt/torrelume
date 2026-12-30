import { tr } from "@/i18n/voice";
import { createHash } from "node:crypto";

/**
 * The route handlers of `/api/atlas/call/*` (docs/02 §11, ADR-0029 + A1, A2). The route
 * files only build `CallDeps` and log; everything worth testing is here, over injected ports
 * (store, Gemini mint, the Atlas agent, Hermes, Telegram, the summary model).
 *
 * Logs carry the route, status, call id, tool name and codes only: never the transcript, the
 * arguments, a read-back, a user turn, a hand-off result or a token (§11.5).
 */
import type { NextResponse } from "next/server";

import { requireAtlasAdmin } from "@/lib/atlas/route-guard";
import type { ResumeInput } from "@/lib/hermes/resume";
import { rateLimit, retryAfterSeconds } from "@/lib/ratelimit";

import { isAffirmed } from "./affirm";
import type { AtlasAgent } from "./atlas-agent";
import {
  USER_TURN_MAX,
  CALL_BEACON_BODY_MAX,
  CALL_BODY_MAX,
  CALL_MODEL,
  HANDOFF_SAY,
  TOOL_REFUSALS,
  callEndRequestSchema,
  callLimitMessage,
  tokenRequestSchema,
  toolRequestSchema,
  transcriptRequestSchema,
  type CallHandoff,
  type CallSummary,
  type CallToken,
  type ToolRefusal,
  type ToolResponse,
  type Turn,
} from "./call-contract";
import type { CallConfig } from "./config";
import {
  deliverAfterHangup,
  deliveriesFor,
  denyWaitingPrompts,
  dropMailText,
  mailRequest,
  scheduleDeliveryDrop,
  serveHandoff,
  startHandoff,
  stopKilledHandoffs,
  type HandoffDeps,
  type HermesPort,
} from "./handoffs";
import { callJson, callJsonError, isUuid, readCallBody, withLock } from "./http";
import { buildSystemInstruction } from "./instruction";
import { checkNewCall, leftNow } from "./limits";
import { billedEur, upperBoundEur } from "./prices";
import { redactTurns, type TranscriptTurn } from "./redact";
import { buildSetup, buildVocabulary } from "./setup";
import type { CallRow, CallStore, GateAnswer, HandoffRow, TaskRef, ToolEntry } from "./store";
import { buildSummary, type SummariseFn } from "./summary";
import { monthRange, spokenTime } from "./time";
import type { MintInput, MintResult } from "./token";
import { refusalMessage, runRead, runWrite, type ExecOutcome } from "./tools/execute";
import {
  briefBinding,
  buildReadback,
  commandSpeakable,
  promptBinding,
  waitingPrompt,
  workerBrief,
} from "./tools/readback";
import { readbackHeard } from "./heard";
import {
  TOOL_KINDS,
  TOOL_SCHEMAS,
  isToolName,
  type ToolArgs,
  type ToolName,
} from "./tools/registry";

export interface CallDeps {
  readonly store: CallStore;
  readonly config: CallConfig;
  readonly now: () => Date;
  readonly mint: (input: Omit<MintInput, "apiKey" | "fetch">) => Promise<MintResult>;
  readonly agent: AtlasAgent;
  readonly hermes: HermesPort;
  readonly notify: (text: string) => Promise<boolean>;
  readonly summarise: SummariseFn;
  /** The Hermes kanban resume after an approval decision, as `decideTaskApproval` does. */
  readonly resumeApproval: (input: ResumeInput) => Promise<unknown>;
  /** The torrelume bot's message for a mail request, settled as after a decision in the app. */
  readonly settleMailMessage: (grantId: string) => Promise<void>;
  /** 32 random bytes, base64url (confirm ids, tap nonces). */
  readonly randomId: () => string;
  readonly log: (
    level: "info" | "warn" | "error",
    event: string,
    fields: Record<string, unknown>,
  ) => void;
  /** `true` (default) runs the after-call work detached; tests await it. */
  readonly detach?: boolean;
}

export interface Handled {
  readonly response: NextResponse;
  readonly fields?: Record<string, unknown>;
}

const TOKEN_LIMIT = { limit: 10, windowMs: 60_000 } as const;
const TOOL_LIMIT = { limit: 30, windowMs: 60_000 } as const;
const GRACE_MS = 60_000;
const TRANSCRIPT_WINDOW_MS = 10 * 60_000;
/** `atlas_calls.transcript` ≤ 512 KB (a little margin for the jsonb text). */
export const TRANSCRIPT_MAX_BYTES = 500 * 1024;
const TOOLS_MAX_ENTRIES = 2000;
const MAX_TOKENS_MINTED = 100;

function handoffDeps(deps: CallDeps): HandoffDeps {
  return {
    store: deps.store,
    hermes: deps.hermes,
    notify: deps.notify,
    now: deps.now,
    log: (event, fields) => deps.log("info", event, fields),
  };
}

function callEndsAt(call: Pick<CallRow, "started_at" | "max_seconds">): Date {
  return new Date(Date.parse(call.started_at) + call.max_seconds * 1000);
}

/* ==============================================================================================
 * POST /api/atlas/call/token (§11.1)
 * ============================================================================================ */

async function buildCallSetup(deps: CallDeps, now: Date): Promise<Record<string, unknown>> {
  let projects: { name: string; slug: string }[] = [];
  let organizations: string[] = [];
  try {
    [projects, organizations] = await Promise.all([
      deps.store.lookups.projects(200),
      deps.store.lookups.organizations(60),
    ]);
  } catch {
    deps.log("warn", "voice.setup_lookup_failed", {});
  }
  return buildSetup({
    systemInstruction: buildSystemInstruction({ now, projects }),
    vocabulary: buildVocabulary(
      [...projects.map((p) => p.name), ...organizations],
      deps.config.vocabulary,
    ),
    voiceName: deps.config.voiceName,
  });
}

function mintError(result: Extract<MintResult, { ok: false }>): NextResponse {
  if (result.failure === "misconfigured") return callJsonError("voice_misconfigured");
  if (result.failure === "offline") return callJsonError("voice_offline");
  return callJsonError("voice_rejected");
}

export async function handleToken(deps: CallDeps, request: Request): Promise<Handled> {
  const gate = await requireAtlasAdmin(request, { write: true });
  if (!gate.ok) return { response: gate.response };

  const body = await readCallBody(request, tokenRequestSchema, CALL_BODY_MAX);
  if (!body.ok) return { response: body.response };

  const limited = rateLimit(`atlas-call-token:${gate.user.id}`, TOKEN_LIMIT);
  if (!limited.ok) {
    return {
      response: callJsonError("rate_limited", {
        headers: { "retry-after": String(retryAfterSeconds(limited.retryAfterMs)) },
      }),
    };
  }

  const { config } = deps;
  return withLock("atlas-call:token", async () => {
    // §11.1 order: "Parar tudo" → call_active → month → day → (re-mint) call.
    if (await deps.store.voiceStopped()) {
      return { response: callJsonError("voice_offline"), fields: { stopped: true } };
    }
    if (config.apiKey === null) {
      return { response: callJsonError("voice_misconfigured", { message: VOICE_NOT_SET_UP }) };
    }
    const now = deps.now();
    return body.data.call_id === undefined
      ? newCall(deps, now)
      : remint(deps, body.data.call_id, now);
  });
}

/** No key at all: an integration nobody set up, not one that is broken. */
export const VOICE_NOT_SET_UP = tr(
  "Voice calls are not set up on this server. They need GEMINI_VOICE_API_KEY.",
);

async function newCall(deps: CallDeps, now: Date): Promise<Handled> {
  const { config, store } = deps;
  const open = await store.openCall();
  if (open !== null) {
    return {
      response: callJsonError("call_active", { details: { call_id: open.id } }),
      fields: { call_id: open.id },
    };
  }
  const rows = await store.callsSince(monthRange(now).from.toISOString());
  const verdict = checkNewCall(rows, config, now);
  if (!verdict.ok) {
    const value = verdict.limit === "day" ? config.dayMinutes : config.monthEur;
    return {
      response: callJsonError("call_limit", {
        message: callLimitMessage(verdict.limit, value),
        details: { limit: verdict.limit, resets_at: verdict.resetsAt },
      }),
      fields: { limit: verdict.limit },
    };
  }

  const inserted = await store.insertCall({
    model: CALL_MODEL,
    max_seconds: verdict.maxSeconds,
    limits: {
      call_minutes: config.maxMinutes,
      day_minutes: config.dayMinutes,
      month_eur: config.monthEur,
      day_seconds_left: verdict.daySecondsLeft,
      month_eur_left: verdict.monthEurLeft,
      require_tap: config.requireTap,
    },
  });
  if (!inserted.ok) return { response: callJsonError("voice_offline"), fields: { stopped: true } };
  const call = inserted.call;
  const endsAt = callEndsAt(call);

  const setup = await buildCallSetup(deps, now);
  const minted = await deps.mint({
    setup,
    expiresAt: new Date(endsAt.getTime() + 5 * 60_000),
    now,
  });
  if (!minted.ok) {
    await store.updateCall(
      call.id,
      {
        ended_at: deps.now().toISOString(),
        end_reason: "error",
        seconds: 0,
        cost_eur: 0,
        input_tokens: 0,
        output_tokens: 0,
      },
      { open: true },
    );
    return {
      response: mintError(minted),
      fields: {
        call_id: call.id,
        mint: minted.failure,
        upstream_status: minted.status ?? null,
        ...(minted.detail !== undefined ? { upstream_detail: minted.detail } : {}),
      },
    };
  }

  const token: CallToken = {
    call_id: call.id,
    created: true,
    token: minted.token,
    new_session_expires_at: minted.newSessionExpiresAt,
    expires_at: minted.expiresAt,
    model: CALL_MODEL,
    limits: {
      call_minutes: config.maxMinutes,
      day_minutes: config.dayMinutes,
      month_eur: config.monthEur,
      call_ends_at: endsAt.toISOString(),
      day_seconds_left: verdict.daySecondsLeft,
      month_eur_left: verdict.monthEurLeft,
    },
  };
  return {
    response: callJson(token),
    fields: {
      call_id: call.id,
      created: true,
      max_seconds: call.max_seconds,
      ...(minted.vocabularyDropped ? { vocabulary_dropped: true } : {}),
    },
  };
}

async function remint(deps: CallDeps, callId: string, now: Date): Promise<Handled> {
  const { config, store } = deps;
  const call = await store.getCall(callId);
  if (call === null) return { response: callJsonError("not_found") };
  if (call.ended_at !== null)
    return { response: callJsonError("call_ended"), fields: { call_id: call.id } };
  const endsAt = callEndsAt(call);
  if (now.getTime() >= endsAt.getTime() || call.tokens_minted >= MAX_TOKENS_MINTED) {
    return {
      response: callJsonError("call_limit", {
        message: callLimitMessage("call", config.maxMinutes),
        details: { limit: "call", resets_at: null },
      }),
      fields: { call_id: call.id, limit: "call" },
    };
  }

  const setup = await buildCallSetup(deps, now);
  const minted = await deps.mint({
    setup,
    expiresAt: new Date(endsAt.getTime() + 5 * 60_000),
    now,
  });
  if (!minted.ok) {
    return {
      response: mintError(minted),
      fields: {
        call_id: call.id,
        mint: minted.failure,
        upstream_status: minted.status ?? null,
        ...(minted.detail !== undefined ? { upstream_detail: minted.detail } : {}),
      },
    };
  }
  const bumped = await store.updateCall(
    call.id,
    { tokens_minted: call.tokens_minted + 1, last_token_at: now.toISOString() },
    { open: true, tokensMinted: call.tokens_minted },
  );
  if (bumped === null) {
    // Ended meanwhile ("Parar tudo" mid-mint) or raced by another re-mint: never hand out the token.
    const current = await store.getCall(call.id);
    if (current?.end_reason === "kill_switch" || (await store.voiceStopped())) {
      return {
        response: callJsonError("voice_offline"),
        fields: { call_id: call.id, stopped: true },
      };
    }
    return {
      response: callJsonError("call_ended"),
      fields: { call_id: call.id, remint_raced: true },
    };
  }
  const rows = await store.callsSince(monthRange(now).from.toISOString());
  const left = leftNow(rows, config, now);
  const token: CallToken = {
    call_id: call.id,
    created: false,
    token: minted.token,
    new_session_expires_at: minted.newSessionExpiresAt,
    expires_at: minted.expiresAt,
    model: CALL_MODEL,
    limits: {
      call_minutes: config.maxMinutes,
      day_minutes: config.dayMinutes,
      month_eur: config.monthEur,
      call_ends_at: endsAt.toISOString(),
      day_seconds_left: left.daySecondsLeft,
      month_eur_left: left.monthEurLeft,
    },
  };
  return {
    response: callJson(token),
    fields: {
      call_id: call.id,
      created: false,
      tokens_minted: call.tokens_minted + 1,
      ...(minted.vocabularyDropped ? { vocabulary_dropped: true } : {}),
    },
  };
}

/* ==============================================================================================
 * POST /api/atlas/call/tool (§11.2, §11.3)
 * ============================================================================================ */

/** Read-backs that would be cut are refused instead (security review): fixed sentences. */
export const TOO_LONG_MESSAGE = tr(
  "The request is too long to read aloud. Ask {owner} for a shorter version, or they can decide in the app.",
);
export const COMMAND_TOO_LONG_MESSAGE = tr(
  "That command can't be decided on a call. {Owner} decides it in /atlas or on Telegram.",
);

export const BRIEF_TOO_LONG_MESSAGE = tr(
  "The task's text is too long to read aloud. Ask {owner} for short instructions for the agent, or they can delegate it in the app.",
);

export const COLLEAGUE_TEXT_MESSAGE = tr(
  "A colleague wrote this task or changed its text. No agent starts on it until {owner} has read it and accepted the text in the app.",
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Every uuid string in the arguments, lower case (recursively). */
export function lowerUuids(value: unknown): unknown {
  if (typeof value === "string") return UUID_RE.test(value) ? value.toLowerCase() : value;
  if (Array.isArray(value)) return value.map(lowerUuids);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, lowerUuids(v)]),
    );
  }
  return value;
}

/**
 * The mandatory tokens of each live read-back (`buildReadback`), by confirm id hash, in this
 * process's memory only: a confirm lives 60 s; after a restart the tokens are gone and the read-back
 * counts as not heard (the model reads it again).
 */
const MANDATORY_KEY = "__torrelumeAtlasCallMandatory";
function mandatoryMap(): Map<string, { at: number; tokens: readonly string[] }> {
  const g = globalThis as unknown as Record<
    string,
    Map<string, { at: number; tokens: readonly string[] }> | undefined
  >;
  g[MANDATORY_KEY] ??= new Map();
  return g[MANDATORY_KEY]!;
}
const confirmKey = (confirmId: string) => createHash("sha256").update(confirmId).digest("hex");
function rememberMandatory(confirmId: string, tokens: readonly string[], now: number): void {
  const map = mandatoryMap();
  for (const [key, entry] of map) if (entry.at < now - 120_000) map.delete(key);
  map.set(confirmKey(confirmId), { at: now, tokens });
}
function takeMandatory(confirmId: string, now: number): readonly string[] | null {
  const entry = mandatoryMap().get(confirmKey(confirmId));
  return entry !== undefined && entry.at >= now - 120_000 ? entry.tokens : null;
}

const SPEND_REASONS = new Set<ToolRefusal>([
  "readback_mismatch",
  "stale_turn",
  "confirm_required",
  "confirm_invalid",
  "confirm_used",
  "call_ended",
  "confirm_expired",
  "confirm_mismatch",
  "no_user_turn",
  "not_affirmed",
  "ui_nonce_invalid",
  "tap_required",
  "args_invalid",
]);

function spendRefusal(answer: GateAnswer): ToolRefusal {
  const reason = typeof answer.reason === "string" ? answer.reason : "";
  return SPEND_REASONS.has(reason as ToolRefusal) ? (reason as ToolRefusal) : "failed";
}

const confirmRefOf = (answer: GateAnswer): number | undefined =>
  typeof answer.confirm_ref === "number" ? answer.confirm_ref : undefined;

interface ToolTrace {
  confirmRef?: number;
  handoffId?: string;
  target?: string;
}

async function recordTool(
  deps: CallDeps,
  call: CallRow,
  tool: string,
  response: ToolResponse,
  trace: ToolTrace,
): Promise<void> {
  const refused = response.outcome === "refused";
  const code = refused ? response.code : undefined;
  const entry: ToolEntry = {
    at: deps.now().toISOString(),
    tool,
    outcome: response.outcome,
    ...(code !== undefined ? { code } : {}),
    ...(trace.confirmRef !== undefined ? { confirm_ref: trace.confirmRef } : {}),
    ...(trace.handoffId !== undefined ? { handoff_id: trace.handoffId } : {}),
  };
  try {
    await deps.store.audit({
      action: "atlas_call.tool",
      resource: `atlas_call:${call.id}`,
      outcome: refused ? "refused" : "allowed",
      ...(code !== undefined ? { reason: code } : {}),
      metadata: {
        tool,
        outcome: response.outcome,
        ...(trace.confirmRef !== undefined ? { confirm_ref: trace.confirmRef } : {}),
        ...(trace.handoffId !== undefined ? { handoff_id: trace.handoffId } : {}),
        ...(trace.target !== undefined ? { target: trace.target } : {}),
      },
    });
  } catch {
    deps.log("error", "voice.tool.audit_failed", { call_id: call.id, tool });
  }
  try {
    await withLock(`atlas-call:${call.id}`, async () => {
      const current = await deps.store.getCall(call.id);
      if (current === null) return;
      const tools = [...current.tools, entry].slice(-TOOLS_MAX_ENTRIES);
      await deps.store.updateCall(call.id, { tools });
    });
  } catch {
    deps.log("error", "voice.tool.trace_failed", { call_id: call.id, tool });
  }
}

const refused = (
  tool: string,
  fcId: string | undefined,
  code: ToolRefusal,
  message?: string,
  details?: { reason: string; contact_id?: string },
): ToolResponse => ({
  tool,
  ...(fcId !== undefined ? { fc_id: fcId } : {}),
  outcome: "refused",
  code,
  message: message ?? TOOL_REFUSALS[code],
  ...(details !== undefined ? { details } : {}),
});

function fromExec(tool: string, fcId: string | undefined, outcome: ExecOutcome): ToolResponse {
  if (outcome.ok) {
    return {
      tool,
      ...(fcId !== undefined ? { fc_id: fcId } : {}),
      outcome: "result",
      result: outcome.result,
    };
  }
  return refused(tool, fcId, outcome.code, refusalMessage(outcome), outcome.details);
}

export async function handleTool(deps: CallDeps, request: Request): Promise<Handled> {
  const gate = await requireAtlasAdmin(request, { write: true });
  if (!gate.ok) return { response: gate.response };

  const body = await readCallBody(request, toolRequestSchema, CALL_BODY_MAX);
  if (!body.ok) return { response: body.response };
  const req = body.data;

  const call = await deps.store.getCall(req.call_id);
  if (call === null) return { response: callJsonError("not_found") };

  const trace: ToolTrace = {};
  let response: ToolResponse;
  try {
    response = await runTool(deps, call, req, trace);
  } catch (error) {
    deps.log("error", "voice.tool.failed", {
      call_id: call.id,
      tool: req.tool,
      error: error instanceof Error ? error.name : "unknown",
    });
    response = refused(req.tool, req.fc_id, "failed");
  }
  await recordTool(deps, call, req.tool, response, trace);
  return {
    response: callJson(response),
    fields: {
      call_id: call.id,
      tool: req.tool,
      outcome: response.outcome,
      ...(response.outcome === "refused" ? { code: response.code } : {}),
    },
  };
}

async function runTool(
  deps: CallDeps,
  call: CallRow,
  req: ReturnType<typeof toolRequestSchema.parse>,
  trace: ToolTrace,
): Promise<ToolResponse> {
  const now = deps.now();
  const fcId = req.fc_id;

  if (call.ended_at !== null || now.getTime() >= callEndsAt(call).getTime() + GRACE_MS) {
    if (call.end_reason === "kill_switch")
      void stopKilledHandoffs(handoffDeps(deps)).catch(() => undefined);
    return refused(req.tool, fcId, "call_ended");
  }
  if (!isToolName(req.tool)) return refused(req.tool, fcId, "tool_unknown");
  const name: ToolName = req.tool;

  // The model can only send `confirm_id` inside the function call's arguments (it is declared on
  // every gated tool): lift it out before the strict parse. A top-level one (the relay) wins.
  const rawArgs: Record<string, unknown> = { ...req.args };
  const argConfirm = rawArgs.confirm_id;
  delete rawArgs.confirm_id;
  const confirmId =
    req.confirm_id ??
    (typeof argConfirm === "string" && argConfirm !== "" ? argConfirm : undefined);

  const parsed = TOOL_SCHEMAS[name].safeParse(rawArgs);
  if (!parsed.success) return refused(name, fcId, "args_invalid");
  // Every uuid lower case before it is hashed, compared or sent (an upper-case id would make the
  // database's own comparison fail after the confirm was spent).
  const args = lowerUuids(parsed.data) as Record<string, unknown>;

  const limited = rateLimit(`atlas-call-tool:${call.id}`, TOOL_LIMIT);
  if (!limited.ok) return refused(name, fcId, "rate_limited");

  const kind = TOOL_KINDS[name];
  const exec = { agent: deps.agent, store: deps.store, now };

  // 2. Read tools and ler_correio: no gate; confirm_id / user_turn are ignored.
  if (kind === "read") return fromExec(name, fcId, await runRead(name, args, exec));
  if (kind === "mail") {
    const mail = args as ToolArgs<"ler_correio">;
    // `conta` must name a known mail account; Hermes gets the resolved id and label, never the
    // model's words (security review).
    const account =
      mail.conta === undefined ? null : await deps.store.lookups.mailAccount(mail.conta);
    if (mail.conta !== undefined && account === null) return refused(name, fcId, "not_found");
    const started = await startHandoff(handoffDeps(deps), {
      call,
      kind: "ler_correio",
      request: mailRequest(mail, account),
      args,
      confirmRef: null,
    });
    if (!started.ok) {
      if (started.handoffId !== null) trace.handoffId = started.handoffId;
      return refused(name, fcId, "atlas_offline");
    }
    trace.handoffId = started.handoff.id;
    return handoffResponse(name, fcId, started.handoff.id);
  }

  // 3. Gated: writes, decisions, perguntar_ao_atlas.
  if (confirmId === undefined) {
    if (req.user_turn !== undefined) return refused(name, fcId, "confirm_required");
    const readback = await buildReadback(name, args, { store: deps.store, callId: call.id, now });
    if (!readback.ok) {
      if (readback.code === "too_long")
        return refused(name, fcId, "args_invalid", TOO_LONG_MESSAGE);
      if (readback.code === "brief_too_long")
        return refused(name, fcId, "args_invalid", BRIEF_TOO_LONG_MESSAGE);
      if (readback.code === "colleague_text")
        return refused(name, fcId, "forbidden", COLLEAGUE_TEXT_MESSAGE);
      if (readback.code === "command_too_long")
        return refused(name, fcId, "forbidden", COMMAND_TOO_LONG_MESSAGE);
      return refused(name, fcId, readback.code);
    }
    const bound = await boundArgs(deps, call, name, args, now);
    if (typeof bound === "string") return refused(name, fcId, bound);
    const newConfirm = deps.randomId();
    const decision = kind === "decision";
    const uiNonce = decision ? deps.randomId() : null;
    const issued = await deps.store.confirmIssue({
      callId: call.id,
      confirmId: newConfirm,
      tool: name,
      args: bound,
      readback: readback.text,
      uiNonce,
      // A command that cannot be decided by voice goes to the on-screen tap (or the app).
      requireTap: decision && (deps.config.requireTap || readback.tapOnly === true),
      turnSeq: req.user_turn_seq ?? null,
    });
    if (issued.ok !== true) {
      const reason =
        issued.reason === "not_found" || issued.reason === "call_ended" ? issued.reason : "failed";
      return refused(name, fcId, reason as ToolRefusal);
    }
    rememberMandatory(newConfirm, readback.mandatory, now.getTime());
    return {
      tool: name,
      ...(fcId !== undefined ? { fc_id: fcId } : {}),
      outcome: "confirm",
      readback: readback.text,
      confirm_id: newConfirm,
      expires_at: String(issued.expires_at),
      ...(decision ? { ui_nonce: uiNonce!, tap_required: issued.tap_required === true } : {}),
      ...(readback.command !== undefined ? { command: readback.command } : {}),
    };
  }

  // Consent is the route's deterministic classification of the owner's turn, never the model's; and the
  // turn answers only the read-back the model actually said (its own output transcription).
  const userTurn = req.user_turn ?? null;
  const storedReadback = await deps.store.confirmReadback(call.id, confirmId);
  const spend = {
    callId: call.id,
    confirmId,
    args,
    userTurn,
    // At the limit the relay may have cut it, and a "no" with it.
    affirmed: isAffirmed(userTurn) && (userTurn?.length ?? 0) < USER_TURN_MAX,
    uiNonce: req.ui_nonce ?? null,
    heard:
      storedReadback !== null &&
      readbackHeard(
        storedReadback,
        req.readback_heard,
        args,
        takeMandatory(confirmId, now.getTime()),
        undefined,
        req.readback_cut === true,
      ).heard,
    turnSeq: req.user_turn_seq ?? null,
  };

  if (name === "decidir_aprovacao") {
    const answer = await deps.store.approvalVoiceDecide(spend);
    trace.confirmRef = confirmRefOf(answer);
    if (answer.ok !== true) return refused(name, fcId, spendRefusal(answer));
    trace.target = String(args.aprovacao_id);
    if (answer.decided !== true) return refused(name, fcId, "conflict");
    const a = args as ToolArgs<"decidir_aprovacao">;
    try {
      await deps.resumeApproval({
        approvalTaskId: String(answer.task_id),
        decision: a.decisao,
        ...(a.resposta !== undefined ? { answer: a.resposta } : {}),
      });
    } catch {
      deps.log("warn", "voice.tool.resume_failed", { call_id: call.id, tool: name });
    }
    return {
      tool: name,
      ...(fcId !== undefined ? { fc_id: fcId } : {}),
      outcome: "result",
      result: { feito: true, aprovacao_id: a.aprovacao_id, decisao: a.decisao },
    };
  }

  if (name === "decidir_pedido_correio") {
    const answer = await deps.store.mailGrantVoiceDecide(spend);
    trace.confirmRef = confirmRefOf(answer);
    trace.target = String(args.pedido_id);
    if (answer.ok !== true) {
      const reason = typeof answer.reason === "string" ? answer.reason : "";
      if (SPEND_REASONS.has(reason as ToolRefusal))
        return refused(name, fcId, reason as ToolRefusal);
      if (reason === "not_found") return refused(name, fcId, "not_found");
      if (reason === "not_pending" || reason === "pending_expired")
        return refused(name, fcId, "conflict");
      if (reason === "invalid_minutes" || reason === "scope_wider_than_requested")
        return refused(name, fcId, "forbidden");
      return refused(name, fcId, "failed");
    }
    try {
      await deps.settleMailMessage(String(args.pedido_id));
    } catch {
      deps.log("warn", "voice.tool.settle_failed", { call_id: call.id, tool: name });
    }
    const expires = typeof answer.expires_at === "string" ? answer.expires_at : null;
    return {
      tool: name,
      ...(fcId !== undefined ? { fc_id: fcId } : {}),
      outcome: "result",
      result: {
        feito: true,
        estado: answer.status === "open" ? tr("open") : tr("refused"),
        ate_pt: expires ? spokenTime(expires, now) : null,
      },
    };
  }

  // The confirmed arguments carry the binding as it is NOW, so a command or a task text that
  // changed since the read-back is confirm_mismatch (and spent).
  const spendArgs = await boundArgs(deps, call, name, args, now);
  if (typeof spendArgs === "string") return refused(name, fcId, spendArgs);
  const answer = await deps.store.confirmSpend({ ...spend, args: spendArgs, tool: name });
  trace.confirmRef = confirmRefOf(answer);
  if (answer.ok !== true) return refused(name, fcId, spendRefusal(answer));
  const confirmRef = trace.confirmRef ?? 0;

  if (name === "decidir_comando_atlas") {
    const a = args as ToolArgs<"decidir_comando_atlas">;
    const found = await waitingPrompt({ store: deps.store, callId: call.id, now }, a.handoff_id);
    if (found === "not_found") return refused(name, fcId, "not_found");
    if (found === "conflict") return refused(name, fcId, "conflict");
    const { handoff } = found;
    const prompt = handoff.prompt!;
    // Re-checked after the spend: the very prompt that was read back; a command that is not
    // decidable by voice only by the tap.
    if (
      promptBinding(prompt) !== spendArgs.prompt_sha256 ||
      (!commandSpeakable(prompt.command) && answer.ui_confirmed !== true) ||
      (prompt.truncated === true && a.escolha === "once")
    ) {
      return refused(name, fcId, "conflict");
    }
    try {
      await deps.hermes.answer(handoff.hermes_run_id!, {
        choice: a.escolha,
        ...(prompt.request_id !== undefined ? { request_id: prompt.request_id } : {}),
      });
    } catch (error) {
      return refused(
        name,
        fcId,
        deps.hermes.failureOf(error) === "atlas_offline" ? "atlas_offline" : "failed",
      );
    }
    await deps.store.updateHandoff(handoff.id, {
      prompt: { ...prompt, choice: a.escolha, decided_at: now.toISOString(), decided_by: "voice" },
    });
    trace.handoffId = handoff.id;
    return {
      tool: name,
      ...(fcId !== undefined ? { fc_id: fcId } : {}),
      outcome: "result",
      result: { feito: true, escolha: a.escolha },
    };
  }

  if (kind === "ask") {
    const a = args as ToolArgs<"perguntar_ao_atlas">;
    const started = await startHandoff(handoffDeps(deps), {
      call,
      kind: "perguntar",
      request: a.pedido,
      args,
      confirmRef,
    });
    if (!started.ok) {
      if (started.handoffId !== null) trace.handoffId = started.handoffId;
      return refused(name, fcId, "atlas_offline");
    }
    trace.handoffId = started.handoff.id;
    return handoffResponse(name, fcId, started.handoff.id);
  }

  // A write through the Agent API: only after an ok spend (just checked). A delegation hands over
  // the very text that was read back, whatever happens to the task meanwhile.
  let writeArgs = args;
  if (name === "delegar_tarefa" && !args.instrucoes) {
    const task = await deps.store.lookups.task(String(args.tarefa_id));
    if (task === null || (spendArgs.brief_sha256 ?? null) !== briefHash(task))
      return refused(name, fcId, "conflict");
    if (workerBrief(task) !== null) writeArgs = { ...args, instrucoes: task.description };
  }
  const outcome = await runWrite(name, writeArgs, confirmRef, exec);
  if (outcome.ok && outcome.target !== undefined) trace.target = outcome.target;
  return fromExec(name, fcId, outcome);
}

const briefHash = (task: TaskRef): string | null =>
  workerBrief(task) === null ? null : briefBinding(task);

/**
 * The arguments as the confirm holds them: with the SHA-256 of what they point at, when that decides
 * what runs. A command decision is bound to the exact prompt (command, request id, raised at); a
 * delegation without instructions to the task text the worker will get.
 */
async function boundArgs(
  deps: CallDeps,
  call: CallRow,
  name: ToolName,
  args: Record<string, unknown>,
  now: Date,
): Promise<Record<string, unknown> | ToolRefusal> {
  if (name === "decidir_comando_atlas") {
    const found = await waitingPrompt(
      { store: deps.store, callId: call.id, now },
      String(args.handoff_id),
    );
    if (typeof found === "string") return found;
    return { ...args, prompt_sha256: promptBinding(found.handoff.prompt!) };
  }
  if (name === "delegar_tarefa" && !args.instrucoes) {
    const task = await deps.store.lookups.task(String(args.tarefa_id));
    if (task === null) return "not_found";
    const hash = briefHash(task);
    return hash === null ? args : { ...args, brief_sha256: hash };
  }
  return args;
}

function handoffResponse(tool: string, fcId: string | undefined, id: string): ToolResponse {
  return {
    tool,
    ...(fcId !== undefined ? { fc_id: fcId } : {}),
    outcome: "handoff",
    handoff_id: id,
    status: "running",
    say: HANDOFF_SAY,
  };
}

/* ==============================================================================================
 * GET /api/atlas/call/handoff/{id} (§11.3)
 * ============================================================================================ */

function toCallHandoff(row: HandoffRow, result: string | null): CallHandoff {
  const waiting = row.prompt !== null && row.prompt.choice === null && row.status === "running";
  return {
    id: row.id,
    call_id: row.call_id,
    kind: row.kind,
    status: row.status,
    started_at: row.started_at,
    finished_at: row.finished_at,
    result: row.status === "done" ? result : null,
    error: (row.error as CallHandoff["error"]) ?? null,
    prompt: waiting
      ? {
          command: row.prompt!.command,
          description: row.prompt!.description,
          choices: ["once", "deny"],
        }
      : null,
  };
}

export async function handleHandoffPoll(
  deps: CallDeps,
  request: Request,
  id: string | undefined,
): Promise<Handled> {
  const gate = await requireAtlasAdmin(request);
  if (!gate.ok) return { response: gate.response };
  if (!isUuid(id)) return { response: callJsonError("not_found") };

  const row = await deps.store.getHandoff(id);
  if (row === null) return { response: callJsonError("not_found") };
  const call = await deps.store.getCall(row.call_id);
  if (call === null) return { response: callJsonError("not_found") };
  if (call.end_reason === "kill_switch") {
    void stopKilledHandoffs(handoffDeps(deps)).catch(() => undefined);
    return { response: callJsonError("call_ended"), fields: { call_id: call.id } };
  }
  const served = await serveHandoff(handoffDeps(deps), row, call.ended_at === null);
  return {
    response: callJson(toCallHandoff(served.row, served.result)),
    fields: { call_id: call.id, handoff_id: row.id, status: served.row.status },
  };
}

/* ==============================================================================================
 * Transcript merge (POST transcript and end, §11.4)
 * ============================================================================================ */

export interface MergeResult {
  readonly transcript: TranscriptTurn[];
  readonly stored: number;
  readonly ignored: number;
  readonly truncated: boolean;
}

/**
 * New turns merged into the stored ones by `seq` (a stored `seq` is ignored), each `at` moved to the
 * server clock by the request's skew, then the WHOLE transcript redacted (`redactTurns`): the
 * browser's tags are dropped, the server's tool timeline and content backstop decide. Past the
 * size cap the newest new turns are dropped and `truncated` is set.
 */
export function mergeTranscript(
  call: Pick<CallRow, "transcript" | "transcript_truncated">,
  turns: readonly Turn[],
  skewMs: number,
  deliveries: Parameters<typeof redactTurns>[1],
): MergeResult {
  const known = new Set(call.transcript.map((t) => t.seq));
  const fresh: TranscriptTurn[] = [];
  let ignored = 0;
  for (const turn of turns) {
    if (known.has(turn.seq) || call.transcript_truncated) {
      ignored += 1;
      continue;
    }
    known.add(turn.seq);
    const at = Date.parse(turn.at);
    fresh.push({
      seq: turn.seq,
      role: turn.role,
      text: turn.text,
      at: Number.isNaN(at) ? turn.at : new Date(at + skewMs).toISOString(),
    });
  }
  let truncated = call.transcript_truncated;
  let kept = fresh.sort((a, b) => a.seq - b.seq);
  const build = () => redactTurns([...call.transcript, ...kept], deliveries, { skewMs: 0 });
  let transcript = build();
  const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
  while (kept.length > 0 && size(transcript) > TRANSCRIPT_MAX_BYTES) {
    kept = kept.slice(0, -1);
    truncated = true;
    transcript = build();
  }
  return {
    transcript,
    stored: kept.length,
    ignored: ignored + (fresh.length - kept.length),
    truncated,
  };
}

function skewOf(clientNow: string, receivedAt: Date): number {
  const client = Date.parse(clientNow);
  return Number.isNaN(client) ? 0 : receivedAt.getTime() - client;
}

async function mergeInto(
  deps: CallDeps,
  callId: string,
  turns: readonly Turn[],
  skewMs: number,
): Promise<MergeResult | null> {
  const call = await deps.store.getCall(callId);
  if (call === null) return null;
  const handoffs = await deps.store.listCallHandoffs(callId);
  const merged = mergeTranscript(
    call,
    turns,
    skewMs,
    deliveriesFor(callId, handoffs, deps.now().getTime()),
  );
  if (merged.stored > 0 || merged.truncated !== call.transcript_truncated) {
    await deps.store.updateCall(callId, {
      transcript: merged.transcript,
      transcript_truncated: merged.truncated,
    });
  }
  return merged;
}

export async function handleTranscript(deps: CallDeps, request: Request): Promise<Handled> {
  const gate = await requireAtlasAdmin(request, { write: true });
  if (!gate.ok) return { response: gate.response };
  const receivedAt = deps.now();
  const body = await readCallBody(request, transcriptRequestSchema, CALL_BEACON_BODY_MAX);
  if (!body.ok) return { response: body.response };

  const call = await deps.store.getCall(body.data.call_id);
  if (call === null) return { response: callJsonError("not_found") };
  // "Parar tudo": the client hangs up on this even when no tool call is in flight.
  if (call.end_reason === "kill_switch") {
    void stopKilledHandoffs(handoffDeps(deps)).catch(() => undefined);
    return {
      response: callJsonError("call_ended"),
      fields: { call_id: call.id, kill_switch: true },
    };
  }
  if (
    call.ended_at !== null &&
    receivedAt.getTime() > Date.parse(call.ended_at) + TRANSCRIPT_WINDOW_MS
  ) {
    return { response: callJsonError("call_ended"), fields: { call_id: call.id } };
  }
  const merged = await withLock(`atlas-call:${call.id}`, () =>
    mergeInto(deps, call.id, body.data.turns, skewOf(body.data.client_now, receivedAt)),
  );
  if (merged === null) return { response: callJsonError("not_found") };
  return {
    response: callJson({
      stored: merged.stored,
      ignored: merged.ignored,
      truncated: merged.truncated,
    }),
    fields: { call_id: call.id, stored: merged.stored, ignored: merged.ignored },
  };
}

/* ==============================================================================================
 * POST /api/atlas/call/end (§11.4)
 * ============================================================================================ */

function summaryOf(call: CallRow): CallSummary {
  return {
    id: call.id,
    started_at: call.started_at,
    ended_at: call.ended_at ?? call.started_at,
    seconds: call.seconds ?? 0,
    cost_eur: call.cost_eur ?? 0,
    cost_estimated: call.cost_estimated,
    end_reason: call.end_reason ?? "error",
  };
}

async function recordUsage(deps: CallDeps, callId: string): Promise<void> {
  try {
    const answer = await deps.store.recordUsage(callId);
    if (answer.ok !== true)
      deps.log("warn", "voice.usage_not_recorded", {
        call_id: callId,
        reason: answer.reason ?? null,
      });
  } catch {
    deps.log("error", "voice.usage_failed", { call_id: callId });
  }
}

export async function handleEnd(deps: CallDeps, request: Request): Promise<Handled> {
  const gate = await requireAtlasAdmin(request, { write: true });
  if (!gate.ok) return { response: gate.response };
  const receivedAt = deps.now();
  const body = await readCallBody(request, callEndRequestSchema, CALL_BEACON_BODY_MAX);
  if (!body.ok) return { response: body.response };
  const end = body.data;

  const first = await deps.store.getCall(end.call_id);
  if (first === null) return { response: callJsonError("not_found") };
  const skew = skewOf(end.client_now, receivedAt);

  const outcome = await withLock(`atlas-call:${first.id}`, async () => {
    const call = (await deps.store.getCall(first.id)) ?? first;
    if (call.ended_at === null) {
      const started = Date.parse(call.started_at);
      const seconds = Math.max(
        0,
        Math.min(Math.floor((receivedAt.getTime() - started) / 1000), call.max_seconds + 60),
      );
      const usage = end.usage;
      const merged =
        end.turns !== undefined && end.turns.length > 0
          ? mergeTranscript(
              call,
              end.turns,
              skew,
              deliveriesFor(
                call.id,
                await deps.store.listCallHandoffs(call.id),
                receivedAt.getTime(),
              ),
            )
          : null;
      const updated = await deps.store.updateCall(
        call.id,
        {
          ended_at: receivedAt.toISOString(),
          end_reason: end.end_reason,
          seconds,
          input_tokens: usage?.input_tokens ?? null,
          output_tokens: usage?.output_tokens ?? null,
          cost_eur:
            usage !== undefined ? billedEur(usage, seconds) : upperBoundEur(call.max_seconds),
          cost_estimated: usage === undefined,
          ...(merged !== null
            ? { transcript: merged.transcript, transcript_truncated: merged.truncated }
            : {}),
        },
        { open: true },
      );
      if (updated !== null) {
        await recordUsage(deps, call.id);
        return { call: updated, alreadyEnded: false };
      }
    }
    // Already ended ("Parar tudo", the sweep, a second end): only a missing usage is taken, and
    // turns still inside the transcript window are kept.
    let current = (await deps.store.getCall(call.id)) ?? call;
    if (current.cost_eur === null && end.usage !== undefined) {
      const billed = await deps.store.updateCall(
        current.id,
        {
          input_tokens: end.usage.input_tokens,
          output_tokens: end.usage.output_tokens,
          cost_eur: billedEur(end.usage, current.seconds ?? 0),
          cost_estimated: false,
        },
        { costNull: true },
      );
      if (billed !== null) {
        current = billed;
        await recordUsage(deps, current.id);
      }
    }
    if (
      end.turns !== undefined &&
      end.turns.length > 0 &&
      current.ended_at !== null &&
      receivedAt.getTime() <= Date.parse(current.ended_at) + TRANSCRIPT_WINDOW_MS
    ) {
      await mergeInto(deps, current.id, end.turns, skew);
    }
    return { call: current, alreadyEnded: true };
  });

  // Hand-offs the call view says it spoke in the call.
  for (const id of end.delivered_handoffs ?? []) {
    const row = await deps.store.getHandoff(id);
    if (row === null || row.call_id !== first.id || row.finished_at === null) continue;
    await deps.store.updateHandoff(
      id,
      { delivered_at: receivedAt.toISOString(), delivered_via: "call" },
      { undelivered: true },
    );
  }
  scheduleDeliveryDrop(first.id, receivedAt.getTime());

  if (!outcome.alreadyEnded) {
    const work = afterCall(deps, first.id);
    if (deps.detach === false) await work;
    else void work.catch(() => deps.log("error", "voice.after_call_failed", { call_id: first.id }));
  }

  // A call "Parar tudo" ended: the usage and turns were kept above; the answer says call_ended so
  // the client hangs up and tells the owner why.
  if (outcome.call.end_reason === "kill_switch") {
    void stopKilledHandoffs(handoffDeps(deps)).catch(() => undefined);
    return {
      response: callJsonError("call_ended", { details: { call: summaryOf(outcome.call) } }),
      fields: { call_id: first.id, already_ended: true, end_reason: "kill_switch" },
    };
  }
  return {
    response: callJson({ call: summaryOf(outcome.call), already_ended: outcome.alreadyEnded }),
    fields: {
      call_id: first.id,
      already_ended: outcome.alreadyEnded,
      end_reason: outcome.call.end_reason,
      cost_estimated: outcome.call.cost_estimated,
    },
  };
}

/**
 * After the call (detached from `end`; the sweep repeats what is missing): every prompt still
 * waiting is denied, every finished result not heard in the call goes to Telegram, then the summary.
 */
export async function afterCall(deps: CallDeps, callId: string): Promise<{ telegram: number }> {
  const hd = handoffDeps(deps);
  let telegram = 0;
  await denyWaitingPrompts(hd, callId);
  for (const row of await deps.store.listCallHandoffs(callId)) {
    // A mail text not heard in the call is never served later (§11.3): only the marker remains.
    if (row.kind === "ler_correio") dropMailText(row.id);
    if (row.finished_at !== null && row.delivered_at === null) {
      if (await deliverAfterHangup(hd, row)) telegram += 1;
    }
  }
  if (await sendSummary(deps, callId)) telegram += 1;
  return { telegram };
}

/** Builds the summary from the stored (redacted) transcript, claims it once, sends it. */
export async function sendSummary(deps: CallDeps, callId: string): Promise<boolean> {
  const call = await deps.store.getCall(callId);
  if (call === null || call.ended_at === null || call.summary_sent_at !== null) return false;
  // A call that never started (the token was refused: `error`, nothing said, nothing run) gets a
  // record line and no Telegram message.
  if (call.end_reason === "error" && call.transcript.length === 0 && call.tools.length === 0) {
    await deps.store.updateCall(
      callId,
      { summary_md: tr("The call did not start."), summary_sent_at: deps.now().toISOString() },
      { summaryUnsent: true, ended: true },
    );
    return false;
  }
  const handoffs = await deps.store.listCallHandoffs(callId);
  const summary = await buildSummary({ call, handoffs, summarise: deps.summarise, log: deps.log });
  const claimed = await deps.store.updateCall(
    callId,
    { summary_md: summary, summary_sent_at: deps.now().toISOString() },
    { summaryUnsent: true, ended: true },
  );
  if (claimed === null) return false;
  const sent = await deps.notify(tr("Call summary: {summary}", { summary }));
  if (!sent) deps.log("warn", "voice.summary_telegram_failed", { call_id: callId });
  return sent;
}
