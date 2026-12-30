/**
 * `CallStore` over the service-role client (docs/01 §9.24). Server-only by its caller
 * (`deps.ts`); nothing here reads env.
 *
 * Errors carry the table and the Postgres code only, never row content (a transcript or an
 * argument must not reach a log line).
 */
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { tr } from "@/i18n/voice";
import type { Database, Json } from "@/lib/db/types";

import type { CallUsageRow } from "./limits";
import type { TranscriptTurn } from "./redact";
import type {
  ApprovalRef,
  CallGuard,
  CallLookups,
  CallPatch,
  CallQuery,
  CallRow,
  CallStore,
  GateAnswer,
  HandoffGuard,
  HandoffPatch,
  HandoffQuery,
  HandoffRow,
  MailGrantRef,
  ProjectRef,
  ToolEntry,
} from "./store";

export class CallStoreError extends Error {
  readonly code: string | null;
  constructor(where: string, code: string | null | undefined) {
    super(`atlas call store: ${where} failed${code ? ` (${code})` : ""}`);
    this.name = "CallStoreError";
    this.code = code ?? null;
  }
}

type Client = SupabaseClient<Database>;
type Pg = { code?: string; message?: string } | null;

function check<T>(where: string, result: { data: T; error: Pg }): T {
  if (result.error !== null) throw new CallStoreError(where, result.error.code);
  return result.data;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const asObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const asArray = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

type CallDb = Database["public"]["Tables"]["atlas_calls"]["Row"];
type HandoffDb = Database["public"]["Tables"]["atlas_call_handoffs"]["Row"];

function toCall(row: CallDb): CallRow {
  return {
    id: row.id,
    started_at: row.started_at,
    model: row.model,
    max_seconds: row.max_seconds,
    limits: asObject(row.limits),
    tokens_minted: row.tokens_minted,
    last_token_at: row.last_token_at,
    ended_at: row.ended_at,
    end_reason: row.end_reason,
    seconds: row.seconds,
    input_tokens: row.input_tokens,
    output_tokens: row.output_tokens,
    cost_eur: row.cost_eur === null ? null : Number(row.cost_eur),
    cost_estimated: row.cost_estimated,
    transcript: asArray<TranscriptTurn>(row.transcript),
    transcript_truncated: row.transcript_truncated,
    tools: asArray<ToolEntry>(row.tools),
    summary_md: row.summary_md,
    summary_sent_at: row.summary_sent_at,
  };
}

function toHandoff(row: HandoffDb): HandoffRow {
  return {
    id: row.id,
    call_id: row.call_id,
    kind: row.kind as HandoffRow["kind"],
    request: row.request,
    args: asObject(row.args),
    confirm_ref: row.confirm_ref,
    status: row.status as HandoffRow["status"],
    hermes_session_id: row.hermes_session_id,
    hermes_run_id: row.hermes_run_id,
    prompt: row.prompt === null ? null : (asObject(row.prompt) as unknown as HandoffRow["prompt"]),
    result_md: row.result_md,
    error: row.error,
    started_at: row.started_at,
    finished_at: row.finished_at,
    delivered_at: row.delivered_at,
    delivered_via: row.delivered_via as HandoffRow["delivered_via"],
    stop_sent_at: row.stop_sent_at,
    result_served_at: row.result_served_at,
  };
}

const CALL_COLUMNS =
  "id, started_at, model, max_seconds, limits, tokens_minted, last_token_at, ended_at, end_reason, seconds, input_tokens, output_tokens, cost_eur, cost_estimated, transcript, transcript_truncated, tools, summary_md, summary_sent_at";
const HANDOFF_COLUMNS =
  "id, call_id, kind, request, args, confirm_ref, status, hermes_session_id, hermes_run_id, prompt, result_md, error, started_at, finished_at, delivered_at, delivered_via, stop_sent_at, result_served_at";

/** The RPCs as an untyped call: their answers are jsonb, read by the service with care. */
function rpc(client: Client) {
  return client as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: Pg }>;
  };
}

async function gate(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<GateAnswer> {
  const { data, error } = await rpc(client).rpc(name, args);
  if (error !== null) throw new CallStoreError(name, error.code);
  return asObject(data) as GateAnswer;
}

function lookups(client: Client): CallLookups {
  const projectRef = (row: {
    id: string;
    slug: string;
    name: string;
    archived_at: string | null;
    status: string;
  }): ProjectRef => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    archived: row.archived_at !== null || row.status === "archived",
  });

  async function projectNames(ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = check(
      "projects.names",
      await client
        .from("projects")
        .select("id, name")
        .in("id", [...new Set(ids)]),
    );
    return new Map((rows ?? []).map((p) => [p.id, p.name]));
  }

  async function approvalsFrom(
    rows: Database["public"]["Tables"]["approvals"]["Row"][],
  ): Promise<ApprovalRef[]> {
    if (rows.length === 0) return [];
    const tasks = check(
      "tasks.approvals",
      await client
        .from("tasks")
        .select("id, project_id, source")
        .in(
          "id",
          rows.map((r) => r.task_id),
        ),
    );
    const byTask = new Map((tasks ?? []).map((t) => [t.id, t]));
    const names = await projectNames(
      (tasks ?? []).map((t) => t.project_id).filter((id): id is string => id !== null),
    );
    return rows.map((row) => {
      const task = byTask.get(row.task_id);
      const project = task?.project_id ? (names.get(task.project_id) ?? null) : null;
      return {
        id: row.id,
        decision: row.decision,
        question: row.question,
        options: asArray<unknown>(row.options).filter((o): o is string => typeof o === "string"),
        task_id: row.task_id,
        asked_by: task?.source ?? null,
        project_name: project,
        created_at: row.created_at,
      };
    });
  }

  async function grantsFrom(
    rows: {
      id: string;
      status: string;
      scope: string;
      minutes: number;
      pending_until: string | null;
      account_ids: string[] | null;
      reason: string | null;
      requested_at: string;
    }[],
  ): Promise<MailGrantRef[]> {
    const ids = [...new Set(rows.flatMap((r) => r.account_ids ?? []))];
    const labels = new Map<string, string>();
    if (ids.length > 0) {
      const accounts = check(
        "mail_accounts.labels",
        await client.from("mail_accounts").select("id, label").in("id", ids),
      );
      for (const a of accounts ?? []) labels.set(a.id, a.label);
    }
    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      scope: row.scope === "content" ? "content" : "headers",
      minutes: row.minutes,
      pending_until: row.pending_until,
      accounts: (row.account_ids ?? []).map((id) => labels.get(id) ?? tr("account")),
      reason: row.reason,
      requested_at: row.requested_at,
    }));
  }

  const GRANT_COLUMNS =
    "id, status, scope, minutes, pending_until, account_ids, reason, requested_at";

  const fold = (value: string) =>
    value
      .normalize("NFD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();

  return {
    async organization(id) {
      if (!UUID_RE.test(id)) return null;
      const row = check(
        "organizations.get",
        await client.from("organizations").select("name").eq("id", id).maybeSingle(),
      );
      return row?.name ?? null;
    },
    async mailAccount(ref) {
      const rows = check(
        "mail_accounts.list",
        await client.from("mail_accounts").select("id, label").limit(200),
      );
      const wanted = fold(ref);
      const hit = (rows ?? []).find((a) => a.id === ref || fold(a.label) === wanted);
      return hit === undefined ? null : { id: hit.id, label: hit.label };
    },
    async project(ref) {
      const column = UUID_RE.test(ref) ? "id" : "slug";
      const row = check(
        "projects.get",
        await client
          .from("projects")
          .select("id, slug, name, archived_at, status")
          .eq(column, ref)
          .maybeSingle(),
      );
      return row === null ? null : projectRef(row);
    },
    async projects(limit) {
      const rows = check(
        "projects.list",
        await client
          .from("projects")
          .select("id, slug, name, archived_at, status")
          .is("archived_at", null)
          .order("name")
          .limit(limit),
      );
      return (rows ?? []).map(projectRef).filter((p) => !p.archived);
    },
    async organizations(limit) {
      const rows = check(
        "organizations.list",
        await client
          .from("organizations")
          .select("name")
          .is("archived_at", null)
          .order("updated_at", { ascending: false })
          .limit(limit),
      );
      return (rows ?? []).map((r) => r.name);
    },
    async agentExists(slug) {
      const row = check(
        "agents.get",
        await client.from("agents").select("id").eq("slug", slug).maybeSingle(),
      );
      return row !== null;
    },
    async task(id) {
      const row = check(
        "tasks.get",
        await client
          .from("tasks")
          .select("id, title, project_id, status, description_md, origin, source, edited_by")
          .eq("id", id)
          .is("deleted_at", null)
          .maybeSingle(),
      );
      if (row === null) return null;
      const names = await projectNames(row.project_id ? [row.project_id] : []);
      return {
        id: row.id,
        title: row.title,
        project_name: row.project_id ? (names.get(row.project_id) ?? null) : null,
        status: row.status,
        description: row.description_md,
        origin: row.origin,
        source: row.source,
        colleague: row.edited_by !== null,
      };
    },
    async event(id) {
      const row = check(
        "calendar_events.get",
        await client
          .from("calendar_events")
          .select("id, title, starts_at, all_day, status")
          .eq("id", id)
          .maybeSingle(),
      );
      return row;
    },
    async approval(id) {
      const row = check(
        "approvals.get",
        await client.from("approvals").select("*").eq("id", id).maybeSingle(),
      );
      return row === null ? null : ((await approvalsFrom([row]))[0] ?? null);
    },
    async pendingApprovals(limit) {
      const rows = check(
        "approvals.pending",
        await client
          .from("approvals")
          .select("*")
          .eq("decision", "pending")
          .order("created_at", { ascending: true })
          .limit(limit),
      );
      return approvalsFrom(rows ?? []);
    },
    async mailGrant(id) {
      const row = check(
        "mail_grants.get",
        await client.from("mail_grants").select(GRANT_COLUMNS).eq("id", id).maybeSingle(),
      );
      return row === null ? null : ((await grantsFrom([row]))[0] ?? null);
    },
    async pendingMailGrants(limit) {
      const rows = check(
        "mail_grants.pending",
        await client
          .from("mail_grants")
          .select(GRANT_COLUMNS)
          .eq("status", "pending")
          .gt("pending_until", new Date().toISOString())
          .order("requested_at", { ascending: true })
          .limit(limit),
      );
      return grantsFrom(rows ?? []);
    },
    async contact(id) {
      const row = check(
        "contacts.get",
        await client.from("contacts").select("id, name, archived_at").eq("id", id).maybeSingle(),
      );
      return row === null
        ? null
        : { id: row.id, name: row.name, archived: row.archived_at !== null };
    },
    async interaction(id) {
      const row = check(
        "interactions.get",
        await client
          .from("interactions")
          .select("id, subject, project_id")
          .eq("id", id)
          .maybeSingle(),
      );
      if (row === null) return null;
      const names = await projectNames(row.project_id ? [row.project_id] : []);
      return {
        id: row.id,
        subject: row.subject,
        project_name: row.project_id ? (names.get(row.project_id) ?? null) : null,
      };
    },
  };
}

export function createSupabaseCallStore(client: Client): CallStore {
  return {
    lookups: lookups(client),

    async voiceStopped() {
      const { data, error } = await rpc(client).rpc("atlas_call_voice_stopped", {});
      if (error !== null) throw new CallStoreError("atlas_call_voice_stopped", error.code);
      return data === true;
    },

    async openCall() {
      const rows = check(
        "atlas_calls.open",
        await client
          .from("atlas_calls")
          .select(CALL_COLUMNS)
          .is("ended_at", null)
          .order("started_at", { ascending: false })
          .limit(1),
      );
      const row = (rows ?? [])[0];
      return row === undefined ? null : toCall(row as CallDb);
    },

    async callsSince(iso) {
      const rows = check(
        "atlas_calls.since",
        await client
          .from("atlas_calls")
          .select("id, started_at, ended_at, seconds, max_seconds, cost_eur")
          .gte("started_at", iso),
      );
      return (rows ?? []).map((r): CallUsageRow => ({
        id: r.id,
        started_at: r.started_at,
        ended_at: r.ended_at,
        seconds: r.seconds,
        max_seconds: r.max_seconds,
        cost_eur: r.cost_eur === null ? null : Number(r.cost_eur),
      }));
    },

    async insertCall(input) {
      const { data, error } = await client
        .from("atlas_calls")
        .insert({
          model: input.model,
          max_seconds: input.max_seconds,
          limits: input.limits as Json,
        })
        .select(CALL_COLUMNS)
        .single();
      // 55000: "Parar tudo" holds (atlas_calls_refuse_when_stopped).
      if (error !== null && error.code === "55000") return { ok: false, reason: "stopped" };
      if (error !== null) throw new CallStoreError("atlas_calls.insert", error.code);
      return { ok: true, call: toCall(data as CallDb) };
    },

    async getCall(id) {
      const row = check(
        "atlas_calls.get",
        await client.from("atlas_calls").select(CALL_COLUMNS).eq("id", id).maybeSingle(),
      );
      return row === null ? null : toCall(row as CallDb);
    },

    async updateCall(id, patch: CallPatch, guard: CallGuard = {}) {
      let query = client
        .from("atlas_calls")
        .update(patch as Database["public"]["Tables"]["atlas_calls"]["Update"])
        .eq("id", id);
      if (guard.open === true) query = query.is("ended_at", null);
      if (guard.ended === true) query = query.not("ended_at", "is", null);
      if (guard.costNull === true) query = query.is("cost_eur", null);
      if (guard.summaryUnsent === true) query = query.is("summary_sent_at", null);
      if (guard.tokensMinted !== undefined) query = query.eq("tokens_minted", guard.tokensMinted);
      const rows = check("atlas_calls.update", await query.select(CALL_COLUMNS));
      const row = (rows ?? [])[0];
      return row === undefined ? null : toCall(row as CallDb);
    },

    async listCalls(query: CallQuery) {
      let q = client.from("atlas_calls").select(CALL_COLUMNS);
      if (query.open === true) q = q.is("ended_at", null);
      if (query.open === false) q = q.not("ended_at", "is", null);
      if (query.startedBefore !== undefined) q = q.lt("started_at", query.startedBefore);
      if (query.endedBefore !== undefined) q = q.lt("ended_at", query.endedBefore);
      if (query.endedAfter !== undefined) q = q.gte("ended_at", query.endedAfter);
      if (query.costNull === true) q = q.is("cost_eur", null);
      if (query.summaryUnsent === true) q = q.is("summary_sent_at", null);
      const rows = check(
        "atlas_calls.list",
        await q.order("started_at", { ascending: true }).limit(query.limit ?? 50),
      );
      return (rows ?? []).map((r) => toCall(r as CallDb));
    },

    async insertHandoff(input) {
      const row = check(
        "atlas_call_handoffs.insert",
        await client
          .from("atlas_call_handoffs")
          .insert({
            call_id: input.call_id,
            kind: input.kind,
            request: input.request,
            args: input.args as Json,
            confirm_ref: input.confirm_ref,
            hermes_session_id: input.hermes_session_id,
          })
          .select(HANDOFF_COLUMNS)
          .single(),
      );
      return toHandoff(row as HandoffDb);
    },

    async getHandoff(id) {
      const row = check(
        "atlas_call_handoffs.get",
        await client.from("atlas_call_handoffs").select(HANDOFF_COLUMNS).eq("id", id).maybeSingle(),
      );
      return row === null ? null : toHandoff(row as HandoffDb);
    },

    async updateHandoff(id, patch: HandoffPatch, guard: HandoffGuard = {}) {
      let query = client
        .from("atlas_call_handoffs")
        .update(patch as Database["public"]["Tables"]["atlas_call_handoffs"]["Update"])
        .eq("id", id);
      if (guard.status !== undefined) query = query.eq("status", guard.status);
      if (guard.unserved === true) query = query.is("result_served_at", null);
      if (guard.undelivered === true) query = query.is("delivered_at", null);
      if (guard.stopUnsent === true) query = query.is("stop_sent_at", null);
      const rows = check("atlas_call_handoffs.update", await query.select(HANDOFF_COLUMNS));
      const row = (rows ?? [])[0];
      return row === undefined ? null : toHandoff(row as HandoffDb);
    },

    async listCallHandoffs(callId) {
      const rows = check(
        "atlas_call_handoffs.call",
        await client
          .from("atlas_call_handoffs")
          .select(HANDOFF_COLUMNS)
          .eq("call_id", callId)
          .order("started_at", { ascending: true }),
      );
      return (rows ?? []).map((r) => toHandoff(r as HandoffDb));
    },

    async listHandoffs(query: HandoffQuery) {
      let q = client.from("atlas_call_handoffs").select(HANDOFF_COLUMNS);
      if (query.status !== undefined) q = q.eq("status", query.status);
      if (query.startedBefore !== undefined) q = q.lt("started_at", query.startedBefore);
      if (query.stopUnsent === true) q = q.eq("status", "stopped").is("stop_sent_at", null);
      if (query.undelivered === true) q = q.not("finished_at", "is", null).is("delivered_at", null);
      const rows = check(
        "atlas_call_handoffs.list",
        await q.order("started_at", { ascending: true }).limit(query.limit ?? 50),
      );
      return (rows ?? []).map((r) => toHandoff(r as HandoffDb));
    },

    confirmIssue(input) {
      return gate(client, "atlas_call_confirm_issue", {
        p_call_id: input.callId,
        p_confirm_id: input.confirmId,
        p_tool: input.tool,
        p_args: input.args,
        p_readback: input.readback,
        p_ui_nonce: input.uiNonce,
        p_require_tap: input.requireTap,
        p_turn_seq: input.turnSeq,
      });
    },
    async confirmReadback(callId, confirmId) {
      const hash = createHash("sha256").update(confirmId).digest("hex");
      const row = check(
        "atlas_call_confirms.readback",
        await client
          .from("atlas_call_confirms")
          .select("readback")
          .eq("confirm_hash", hash)
          .eq("call_id", callId)
          .maybeSingle(),
      );
      return row?.readback ?? null;
    },
    confirmSpend(input) {
      return gate(client, "atlas_call_confirm_spend", {
        p_call_id: input.callId,
        p_confirm_id: input.confirmId,
        p_tool: input.tool,
        p_args: input.args,
        p_user_turn: input.userTurn,
        p_affirmed: input.affirmed,
        p_ui_nonce: input.uiNonce,
        p_heard: input.heard,
        p_turn_seq: input.turnSeq,
      });
    },
    approvalVoiceDecide(input) {
      return gate(client, "approval_voice_decide", {
        p_call_id: input.callId,
        p_confirm_id: input.confirmId,
        p_args: input.args,
        p_user_turn: input.userTurn,
        p_affirmed: input.affirmed,
        p_ui_nonce: input.uiNonce,
        p_heard: input.heard,
        p_turn_seq: input.turnSeq,
      });
    },
    mailGrantVoiceDecide(input) {
      return gate(client, "mail_grant_voice_decide", {
        p_call_id: input.callId,
        p_confirm_id: input.confirmId,
        p_args: input.args,
        p_user_turn: input.userTurn,
        p_affirmed: input.affirmed,
        p_ui_nonce: input.uiNonce,
        p_heard: input.heard,
        p_turn_seq: input.turnSeq,
      });
    },
    recordUsage(callId) {
      return gate(client, "atlas_call_record_usage", { p_call_id: callId });
    },

    async audit(entry) {
      const { error } = await client.rpc("append_audit", {
        p_actor_kind: "owner",
        p_action: entry.action,
        p_outcome: entry.outcome,
        p_resource: entry.resource,
        ...(entry.reason !== undefined ? { p_reason: entry.reason } : {}),
        p_metadata: entry.metadata as Json,
      });
      if (error !== null) throw new CallStoreError("append_audit", error.code);
    },
  };
}
