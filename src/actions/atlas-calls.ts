"use server";

/**
 * "Chamadas" (ADR-0029 D5, A1 (4); docs/02 §11.4): the owner's call history, and deleting a
 * call. The house shape: admin gate, Zod, the cookie-backed client so RLS has its say (`admin_read`
 * on the three tables, `admin_delete` on ended calls only), fixed messages.
 *
 * Reads name their columns: the list never loads a transcript, and a confirm's hashes
 * (`confirm_hash`, `ui_nonce_hash`, `args_sha256`) never leave the database.
 *
 * Deleting: the confirms and hand-offs go by cascade, the trigger `atlas_calls_audit_delete` writes
 * the audit row (counts only), and the `voice` ledger row stays. RLS hides an open call from the
 * DELETE (no error, no row), so the action reads the call first to say why, and treats a delete
 * that touched nothing as the same refusal (the call reopened between the two, or vanished).
 * It also refuses a call not yet billed (`cost_eur` null) and one with a hand-off still at work
 * (`running`, or `stopped` before `stop_sent_at`). Action-level checks: with one admin the race
 * between the read and the DELETE is accepted (no migration).
 */
import { tr } from "@/i18n/atlas";
import { uuidSchema } from "@/lib/contracts/common";
import { dbErrorMessage } from "@/lib/db/error-message";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";
import {
  parseLimits,
  parsePrompt,
  parseTools,
  parseTranscript,
  summaryExcerpt,
  toolCount,
  type CallDetailView,
  type CallListItem,
} from "@/lib/voice/calls-view";

import type { ActionErrorCode } from "./projects";

const UNAUTHORIZED = tr("Admin session required.");
const NOT_FOUND = tr("Call not found.");
const READ_FAILED = tr("Could not load the calls.");
const CALL_OPEN = tr("This call is still open. Hang up first; only an ended call can be deleted.");

const NOT_DELETED = tr("The call was not deleted: it is open or no longer exists.");
const UNBILLED = tr("The call's cost has not been closed yet. Try again in a minute.");
const HANDOFF_BUSY = tr("Atlas is still working on a request from this call.");

/** How many calls the list shows (newest first). */
const LIST_LIMIT = 100;

export type AtlasCallErrorCode =
  ActionErrorCode | "call_open" | "call_unbilled" | "handoff_running";
type Failure = {
  readonly ok: false;
  readonly error: { readonly code: AtlasCallErrorCode; readonly message: string };
};
const fail = (code: AtlasCallErrorCode, message: string): Failure => ({
  ok: false,
  error: { code, message },
});

export type CallsListResult =
  | { readonly ok: true; readonly calls: readonly CallListItem[]; readonly truncated: boolean }
  | Failure;
export type CallDetailResult = { readonly ok: true; readonly call: CallDetailView } | Failure;
export type DeleteCallResult = { readonly ok: true } | Failure;

const LIST_COLUMNS =
  "id, started_at, ended_at, seconds, end_reason, cost_eur, cost_estimated, tools, summary_md";
const DETAIL_COLUMNS =
  "id, started_at, ended_at, seconds, end_reason, cost_eur, cost_estimated, tools, summary_md, summary_sent_at, model, max_seconds, input_tokens, output_tokens, limits, transcript, transcript_truncated";
const CONFIRM_COLUMNS =
  "id, tool, readback, created_at, used_at, outcome, heard, affirmed, ui_confirmed, tap_required, user_turn";
const HANDOFF_COLUMNS =
  "id, kind, request, status, confirm_ref, result_md, error, started_at, finished_at, delivered_via, prompt";

const num = (value: number | string | null): number | null => {
  if (value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** The calls, newest first: when, how long, why it ended, €, tools used, a line of the summary. */
export async function listAtlasCalls(): Promise<CallsListResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("atlas_calls")
    .select(LIST_COLUMNS)
    .order("started_at", { ascending: false })
    .limit(LIST_LIMIT + 1);
  if (error !== null) return fail("internal_error", READ_FAILED);
  const rows = data ?? [];
  return {
    ok: true,
    truncated: rows.length > LIST_LIMIT,
    calls: rows.slice(0, LIST_LIMIT).map((row) => ({
      id: row.id,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      seconds: row.seconds,
      endReason: row.end_reason,
      costEur: num(row.cost_eur),
      costEstimated: row.cost_estimated,
      toolCount: toolCount(row.tools),
      excerpt: summaryExcerpt(row.summary_md),
    })),
  };
}

/** One call: summary, transcript, tools with their confirmations and hand-offs, usage, limits. */
export async function getAtlasCall(id: string): Promise<CallDetailResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("not_found", NOT_FOUND);
  const supabase = await createClient();
  const [callRes, confirmsRes, handoffsRes] = await Promise.all([
    supabase.from("atlas_calls").select(DETAIL_COLUMNS).eq("id", parsed.data).maybeSingle(),
    supabase
      .from("atlas_call_confirms")
      .select(CONFIRM_COLUMNS)
      .eq("call_id", parsed.data)
      .order("created_at", { ascending: true }),
    supabase
      .from("atlas_call_handoffs")
      .select(HANDOFF_COLUMNS)
      .eq("call_id", parsed.data)
      .order("started_at", { ascending: true }),
  ]);
  if (callRes.error !== null || confirmsRes.error !== null || handoffsRes.error !== null) {
    return fail("internal_error", tr("Could not load this call."));
  }
  const row = callRes.data;
  if (row === null) return fail("not_found", NOT_FOUND);
  return {
    ok: true,
    call: {
      id: row.id,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      seconds: row.seconds,
      endReason: row.end_reason,
      costEur: num(row.cost_eur),
      costEstimated: row.cost_estimated,
      toolCount: toolCount(row.tools),
      excerpt: summaryExcerpt(row.summary_md),
      model: row.model,
      maxSeconds: row.max_seconds,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      limits: parseLimits(row.limits),
      summaryMd: row.summary_md,
      summarySentAt: row.summary_sent_at,
      transcript: parseTranscript(row.transcript),
      transcriptTruncated: row.transcript_truncated,
      tools: parseTools(row.tools),
      confirms: (confirmsRes.data ?? []).map((c) => ({
        id: c.id,
        tool: c.tool,
        readback: c.readback,
        createdAt: c.created_at,
        usedAt: c.used_at,
        outcome: c.outcome,
        heard: c.heard,
        affirmed: c.affirmed,
        uiConfirmed: c.ui_confirmed,
        tapRequired: c.tap_required,
        userTurn: c.user_turn,
      })),
      handoffs: (handoffsRes.data ?? []).map((h) => ({
        id: h.id,
        kind: h.kind,
        request: h.request,
        status: h.status,
        confirmRef: h.confirm_ref,
        resultMd: h.result_md,
        error: h.error,
        startedAt: h.started_at,
        finishedAt: h.finished_at,
        deliveredVia: h.delivered_via,
        prompt: parsePrompt(h.prompt),
      })),
    },
  };
}

/** The owner deletes an ended call (A1 (4)). An open call is refused; the € stays in the ledger. */
export async function deleteAtlasCall(id: string): Promise<DeleteCallResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid call."));
  const supabase = await createClient();
  const current = await supabase
    .from("atlas_calls")
    .select("id, ended_at, cost_eur")
    .eq("id", parsed.data)
    .maybeSingle();
  if (current.error !== null) return fail("internal_error", dbErrorMessage(current.error));
  if (current.data === null) return fail("not_found", NOT_FOUND);
  if (current.data.ended_at === null) return fail("call_open", CALL_OPEN);
  // Not billed yet (ended by "Parar tudo" or the sweep, usage still to come): deleting now would
  // lose the call the ledger row is written from.
  if (current.data.cost_eur === null) return fail("call_unbilled", UNBILLED);
  // A hand-off still at work, or stopped here but not yet upstream (`stop_sent_at`): its run and
  // its delivery still need the row (the cascade would take the hand-off with it).
  const handoffs = await supabase
    .from("atlas_call_handoffs")
    .select("status, stop_sent_at")
    .eq("call_id", parsed.data);
  if (handoffs.error !== null) return fail("internal_error", dbErrorMessage(handoffs.error));
  const busy = (handoffs.data ?? []).some(
    (h) => h.status === "running" || (h.status === "stopped" && h.stop_sent_at === null),
  );
  if (busy) return fail("handoff_running", HANDOFF_BUSY);
  const { data, error } = await supabase
    .from("atlas_calls")
    .delete()
    .eq("id", parsed.data)
    .select("id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  // RLS let nothing through: the call is open again or gone. Never report a delete that did not
  // happen as done.
  if ((data ?? []).length === 0) return fail("call_open", NOT_DELETED);
  return { ok: true };
}
