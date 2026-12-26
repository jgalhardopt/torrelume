/**
 * An in-memory `CallStore` for the unit tests. The gate functions mirror migration 123
 * (`atlas_call_confirm_issue` / `_spend`, the two voice deciders, `atlas_call_record_usage`) closely
 * enough to test the route's side of the gate: one use, 60 s, bound to tool + canonical args, the
 * spend's order of reasons, the tap rule. The real functions are tested by pgTAP
 * (`supabase/tests/122-atlas-calls.test.sql`).
 */
import { createHash, randomUUID } from "node:crypto";

import type { CallUsageRow } from "./limits";
import type {
  ApprovalRef,
  AuditEntry,
  CallLookups,
  CallRow,
  CallStore,
  ContactRef,
  EventRef,
  GateAnswer,
  HandoffRow,
  InteractionRef,
  MailGrantRef,
  ProjectRef,
  SpendInput,
  TaskRef,
} from "./store";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** jsonb prints keys sorted (by length, then bytes); any stable order works for equality here. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}
const argsHash = (tool: string, args: unknown) => sha(JSON.stringify(canonical({ tool, args })));

export interface MemoryConfirm {
  id: number;
  call_id: string;
  confirm_hash: string;
  tool: string;
  args: Record<string, unknown>;
  args_sha256: string;
  readback: string;
  ui_nonce_hash: string | null;
  tap_required: boolean;
  created_at: number;
  expires_at: number;
  used_at: number | null;
  outcome: string | null;
  user_turn: string | null;
  affirmed: boolean | null;
  ui_confirmed: boolean | null;
  heard: boolean | null;
  issue_turn_seq: number | null;
  user_turn_seq: number | null;
}

export interface MemoryWorld {
  projects: ProjectRef[];
  organizations: string[];
  agents: string[];
  tasks: TaskRef[];
  events: EventRef[];
  approvals: ApprovalRef[];
  mailGrants: MailGrantRef[];
  contacts: ContactRef[];
  interactions: InteractionRef[];
  organizationsById: { id: string; name: string }[];
  mailAccounts: { id: string; label: string }[];
}

export interface MemoryCallStore extends CallStore {
  readonly calls: Map<string, CallRow>;
  readonly handoffs: Map<string, HandoffRow>;
  readonly confirms: MemoryConfirm[];
  readonly audits: AuditEntry[];
  readonly ledger: Map<string, number>;
  readonly world: MemoryWorld;
  /** Decisions the voice deciders made (approval or grant id → decision). */
  readonly decided: Map<string, string>;
  stopped: boolean;
  clock: () => number;
}

export function emptyWorld(): MemoryWorld {
  return {
    projects: [],
    organizations: [],
    agents: [],
    tasks: [],
    events: [],
    approvals: [],
    mailGrants: [],
    contacts: [],
    interactions: [],
    organizationsById: [],
    mailAccounts: [],
  };
}

export function createMemoryCallStore(
  options: { world?: Partial<MemoryWorld>; clock?: () => number } = {},
): MemoryCallStore {
  const world: MemoryWorld = { ...emptyWorld(), ...options.world };
  const calls = new Map<string, CallRow>();
  const handoffs = new Map<string, HandoffRow>();
  const confirms: MemoryConfirm[] = [];
  const audits: AuditEntry[] = [];
  const ledger = new Map<string, number>();
  const decided = new Map<string, string>();
  let nextConfirm = 1;

  const lookups: CallLookups = {
    async project(ref) {
      return world.projects.find((p) => p.id === ref || p.slug === ref) ?? null;
    },
    async projects(limit) {
      return world.projects.filter((p) => !p.archived).slice(0, limit);
    },
    async organizations(limit) {
      return world.organizations.slice(0, limit);
    },
    async agentExists(slug) {
      return world.agents.includes(slug);
    },
    async task(id) {
      return world.tasks.find((t) => t.id === id) ?? null;
    },
    async event(id) {
      return world.events.find((e) => e.id === id) ?? null;
    },
    async approval(id) {
      return world.approvals.find((a) => a.id === id) ?? null;
    },
    async pendingApprovals(limit) {
      return world.approvals.filter((a) => a.decision === "pending").slice(0, limit);
    },
    async mailGrant(id) {
      return world.mailGrants.find((g) => g.id === id) ?? null;
    },
    async pendingMailGrants(limit) {
      return world.mailGrants.filter((g) => g.status === "pending").slice(0, limit);
    },
    async contact(id) {
      return world.contacts.find((c) => c.id === id) ?? null;
    },
    async interaction(id) {
      return world.interactions.find((i) => i.id === id) ?? null;
    },
    async organization(id) {
      return world.organizationsById.find((o) => o.id === id)?.name ?? null;
    },
    async mailAccount(ref) {
      const fold = (v: string) =>
        v
          .normalize("NFD")
          .replace(/\p{M}+/gu, "")
          .toLowerCase()
          .trim();
      return world.mailAccounts.find((a) => a.id === ref || fold(a.label) === fold(ref)) ?? null;
    },
  };

  const store: MemoryCallStore = {
    calls,
    handoffs,
    confirms,
    audits,
    ledger,
    world,
    decided,
    stopped: false,
    clock: options.clock ?? (() => Date.now()),
    lookups,

    async voiceStopped() {
      return store.stopped;
    },
    async openCall() {
      return [...calls.values()].find((c) => c.ended_at === null) ?? null;
    },
    async callsSince(iso) {
      const from = Date.parse(iso);
      return [...calls.values()]
        .filter((c) => Date.parse(c.started_at) >= from)
        .map((c): CallUsageRow => ({
          id: c.id,
          started_at: c.started_at,
          ended_at: c.ended_at,
          seconds: c.seconds,
          max_seconds: c.max_seconds,
          cost_eur: c.cost_eur,
        }));
    },
    async insertCall(input) {
      if (store.stopped) return { ok: false, reason: "stopped" };
      const now = new Date(store.clock()).toISOString();
      const call: CallRow = {
        id: randomUUID(),
        started_at: now,
        model: input.model,
        max_seconds: input.max_seconds,
        limits: input.limits,
        tokens_minted: 1,
        last_token_at: now,
        ended_at: null,
        end_reason: null,
        seconds: null,
        input_tokens: null,
        output_tokens: null,
        cost_eur: null,
        cost_estimated: false,
        transcript: [],
        transcript_truncated: false,
        tools: [],
        summary_md: null,
        summary_sent_at: null,
      };
      calls.set(call.id, call);
      return { ok: true, call };
    },
    async getCall(id) {
      return calls.get(id) ?? null;
    },
    async updateCall(id, patch, guard = {}) {
      const row = calls.get(id);
      if (row === undefined) return null;
      if (guard.open === true && row.ended_at !== null) return null;
      if (guard.ended === true && row.ended_at === null) return null;
      if (guard.costNull === true && row.cost_eur !== null) return null;
      if (guard.summaryUnsent === true && row.summary_sent_at !== null) return null;
      if (guard.tokensMinted !== undefined && row.tokens_minted !== guard.tokensMinted) return null;
      const next = { ...row, ...patch } as CallRow;
      calls.set(id, next);
      return next;
    },
    async listCalls(query) {
      return [...calls.values()]
        .filter((c) => query.open !== true || c.ended_at === null)
        .filter((c) => query.open !== false || c.ended_at !== null)
        .filter((c) => query.startedBefore === undefined || c.started_at < query.startedBefore)
        .filter(
          (c) =>
            query.endedBefore === undefined ||
            (c.ended_at !== null && Date.parse(c.ended_at) < Date.parse(query.endedBefore)),
        )
        .filter(
          (c) =>
            query.endedAfter === undefined ||
            (c.ended_at !== null && Date.parse(c.ended_at) >= Date.parse(query.endedAfter)),
        )
        .filter((c) => query.costNull !== true || c.cost_eur === null)
        .filter((c) => query.summaryUnsent !== true || c.summary_sent_at === null)
        .slice(0, query.limit ?? 50);
    },

    async insertHandoff(input) {
      const row: HandoffRow = {
        id: randomUUID(),
        call_id: input.call_id,
        kind: input.kind,
        request: input.request,
        args: input.args,
        confirm_ref: input.confirm_ref,
        status: "running",
        hermes_session_id: input.hermes_session_id,
        hermes_run_id: null,
        prompt: null,
        result_md: null,
        error: null,
        started_at: new Date(store.clock()).toISOString(),
        finished_at: null,
        delivered_at: null,
        delivered_via: null,
        stop_sent_at: null,
        result_served_at: null,
      };
      if (row.kind === "perguntar" && row.confirm_ref === null) {
        throw new Error("atlas_call_handoffs_gated");
      }
      handoffs.set(row.id, row);
      return row;
    },
    async getHandoff(id) {
      return handoffs.get(id) ?? null;
    },
    async updateHandoff(id, patch, guard = {}) {
      const row = handoffs.get(id);
      if (row === undefined) return null;
      if (guard.status !== undefined && row.status !== guard.status) return null;
      if (guard.unserved === true && row.result_served_at !== null) return null;
      if (guard.undelivered === true && row.delivered_at !== null) return null;
      if (guard.stopUnsent === true && row.stop_sent_at !== null) return null;
      const next = { ...row, ...patch } as HandoffRow;
      handoffs.set(id, next);
      return next;
    },
    async listCallHandoffs(callId) {
      return [...handoffs.values()].filter((h) => h.call_id === callId);
    },
    async listHandoffs(query) {
      return [...handoffs.values()]
        .filter((h) => query.status === undefined || h.status === query.status)
        .filter((h) => query.startedBefore === undefined || h.started_at < query.startedBefore)
        .filter(
          (h) => query.stopUnsent !== true || (h.status === "stopped" && h.stop_sent_at === null),
        )
        .filter(
          (h) => query.undelivered !== true || (h.finished_at !== null && h.delivered_at === null),
        )
        .slice(0, query.limit ?? 50);
    },

    async confirmIssue(input) {
      const call = calls.get(input.callId);
      if (!/^[A-Za-z0-9_-]{22,64}$/.test(input.confirmId) || input.readback.trim() === "")
        return { ok: false, reason: "invalid_request" };
      if (input.uiNonce !== null && !input.tool.startsWith("decidir_"))
        return { ok: false, reason: "invalid_request" };
      if (input.requireTap && input.uiNonce === null)
        return { ok: false, reason: "invalid_request" };
      if (call === undefined) return { ok: false, reason: "not_found" };
      if (call.ended_at !== null) return { ok: false, reason: "call_ended" };
      const now = store.clock();
      // One open confirm per call (migration 123): older unspent ones are voided.
      for (const c of confirms) {
        if (c.call_id === input.callId && c.used_at === null) {
          c.used_at = now;
          c.outcome = "superseded";
          c.affirmed = false;
          c.ui_confirmed = false;
          c.heard = false;
        }
      }
      confirms.push({
        id: nextConfirm++,
        call_id: input.callId,
        confirm_hash: sha(input.confirmId),
        tool: input.tool,
        args: input.args,
        args_sha256: argsHash(input.tool, input.args),
        readback: input.readback.trim(),
        ui_nonce_hash: input.uiNonce === null ? null : sha(input.uiNonce),
        tap_required: input.requireTap,
        created_at: now,
        expires_at: now + 60_000,
        used_at: null,
        outcome: null,
        user_turn: null,
        affirmed: null,
        ui_confirmed: null,
        heard: null,
        issue_turn_seq: input.turnSeq,
        user_turn_seq: null,
      });
      return {
        ok: true,
        expires_at: new Date(now + 60_000).toISOString(),
        tap_required: input.requireTap,
      };
    },

    async confirmReadback(callId, confirmId) {
      const row = confirms.find((c) => c.confirm_hash === sha(confirmId) && c.call_id === callId);
      return row?.readback ?? null;
    },

    async confirmSpend(input) {
      return spend(input, input.tool);
    },

    async approvalVoiceDecide(input) {
      const s = spend(input, "decidir_aprovacao");
      if (s.ok !== true) return { ...s, call_id: input.callId };
      const id = String(input.args.aprovacao_id);
      const approval = world.approvals.find((a) => a.id === id);
      if (approval === undefined || approval.decision !== "pending") {
        return { decided: false, ok: true, call_id: input.callId, confirm_ref: s.confirm_ref };
      }
      const decision = String(input.args.decisao);
      world.approvals = world.approvals.map((a) => (a.id === id ? { ...a, decision } : a));
      decided.set(id, decision);
      return {
        decided: true,
        task_id: approval.task_id,
        approval_id: id,
        decision,
        ok: true,
        call_id: input.callId,
        confirm_ref: s.confirm_ref,
      };
    },

    async mailGrantVoiceDecide(input) {
      const s = spend(input, "decidir_pedido_correio");
      if (s.ok !== true) return { ...s, call_id: input.callId };
      const id = String(input.args.pedido_id);
      const grant = world.mailGrants.find((g) => g.id === id);
      if (grant === undefined) return { ok: false, reason: "not_found", grant_id: id };
      if (grant.status !== "pending") return { ok: false, reason: "not_pending", grant_id: id };
      const allow = input.args.decisao === "permitir";
      if (allow && input.args.ambito === "content" && grant.scope === "headers")
        return { ok: false, reason: "scope_wider_than_requested", grant_id: id };
      const status = allow ? "open" : "refused";
      world.mailGrants = world.mailGrants.map((g) => (g.id === id ? { ...g, status } : g));
      decided.set(id, status);
      return { ok: true, grant_id: id, status, call_id: input.callId, confirm_ref: s.confirm_ref };
    },

    async recordUsage(callId) {
      const call = calls.get(callId);
      if (call === undefined) return { ok: false, reason: "not_found" };
      if (call.ended_at === null) return { ok: false, reason: "not_ended" };
      if (call.cost_eur === null) return { ok: false, reason: "no_usage" };
      const duplicate = ledger.has(callId);
      if (!duplicate) ledger.set(callId, call.cost_eur);
      return { ok: true, ledger_id: 1, duplicate };
    },

    async audit(entry) {
      audits.push(entry);
    },
  };

  function spend(input: SpendInput, tool: string): GateAnswer {
    if (input.confirmId.trim() === "") return { ok: false, reason: "confirm_required" };
    if (!/^[A-Za-z0-9_-]{22,64}$/.test(input.confirmId))
      return { ok: false, reason: "confirm_invalid" };
    const row = confirms.find((c) => c.confirm_hash === sha(input.confirmId));
    if (row === undefined || row.call_id !== input.callId)
      return { ok: false, reason: "confirm_invalid" };
    if (row.used_at !== null) {
      const reason = row.outcome === "superseded" ? "confirm_invalid" : "confirm_used";
      return { ok: false, reason, confirm_ref: row.id };
    }
    const now = store.clock();
    const ui = input.uiNonce !== null && row.ui_nonce_hash === sha(input.uiNonce);
    const turn = input.userTurn?.trim() ? input.userTurn.trim() : null;
    let reason: string | null = null;
    if (calls.get(row.call_id)?.ended_at !== null) reason = "call_ended";
    else if (row.expires_at <= now) reason = "confirm_expired";
    else if (tool !== row.tool || argsHash(tool, input.args) !== row.args_sha256)
      reason = "confirm_mismatch";
    else if (input.uiNonce !== null && !ui) reason = "ui_nonce_invalid";
    else if (row.tap_required) reason = ui ? null : "tap_required";
    else if (!input.heard) reason = "readback_mismatch";
    else if (
      input.turnSeq === null ||
      row.issue_turn_seq === null ||
      input.turnSeq <= row.issue_turn_seq ||
      confirms.some(
        (c) =>
          c.call_id === row.call_id &&
          c.used_at !== null &&
          (c.user_turn_seq ?? -1) >= input.turnSeq!,
      )
    )
      reason = "stale_turn";
    else if (turn === null) reason = "no_user_turn";
    else if (!input.affirmed) reason = "not_affirmed";
    row.used_at = now;
    row.outcome = reason ?? "ok";
    row.user_turn = turn;
    row.affirmed = input.affirmed;
    row.ui_confirmed = ui;
    row.heard = input.heard;
    row.user_turn_seq = input.turnSeq;
    if (reason !== null) return { ok: false, reason, confirm_ref: row.id };
    return { ok: true, confirm_ref: row.id, tool: row.tool, ui_confirmed: ui };
  }

  return store;
}
