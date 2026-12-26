"use server";

/**
 * ADR-0026 D2, D6, A3 — the owner's decisions on Atlas's mail access, from the app.
 *
 *   - Aprovações: the request Atlas made (`listMailRequests`), and `/approvals/mail/<id>`
 *     (`getMailRequest`, `decideMailRequest`): allow (the requested scope or less, 1–120 minutes) or
 *     refuse. The Agent API's approve route refuses a mail grant, so this is the only place
 *     a request is decided besides torrelume's own bot.
 *   - Correio › Contas, "O Atlas e o correio" (`getAtlasMailState`, `setAtlasAccountAccess`,
 *     `openMailWindow`, `closeMailWindow`): which accounts Atlas may ever be given, and a window the owner
 *     opens himself ("Deixar o Atlas ler…") or closes.
 *   - Sentinela reads the same state plus the recent calls (`getMailSentinela`).
 *
 * Gate: every change needs an admin session **and** a fresh email-OTP mark (`requireFreshAdmin`,
 * the same gate as the Correio routes); reads need the admin session. Every read and write goes
 * through the owner's cookie client: the tables are RLS admin-read only and the four functions of
 * migration 102 are granted to `authenticated` and check `is_admin()` themselves, so the service
 * role would be refused. The service-role calls are the closing line after "Fechar"
 * (`mail_grant_closing_claim`) and the edit of the request's Telegram message after
 * a decision here (`torrelume_bot_messages`).
 *
 * Errors are fixed Portuguese sentences keyed on the functions' reason codes; database text never
 * reaches the screen.
 */
import { tr } from "@/i18n/mail";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { uuidSchema } from "@/lib/contracts/common";
import { torrelumeBotConfig, settleAfterAppDecision } from "@/lib/torrelume-bot/mail";
import {
  MAIL_WINDOW_DEFAULT_MINUTES,
  MAIL_WINDOW_MAX_MINUTES,
  type AtlasMailState,
  type MailAccountRef,
  type MailGrantScope,
  type MailGrantStatus,
  type MailGrantView,
  type MailUseView,
} from "@/lib/mail/atlas-access";
import { sendClosingLines } from "@/lib/mail/closing-line";
import { requireFreshAdmin } from "@/lib/mail/fresh-admin";
import { log } from "@/lib/log";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getAdminUser } from "@/lib/supabase/session";

import type { ActionError, ActionErrorCode } from "./projects";

type Failure = { readonly ok: false; readonly error: ActionError };
const fail = (code: ActionErrorCode, message: string): Failure => ({
  ok: false,
  error: { code, message },
});

const UNAUTHORIZED = tr("Admin session required.");
const READ_FAILED = tr("Could not read Atlas's access to mail.");

/** Part a's reason codes → what the owner reads. */
const REASON_MESSAGES: Readonly<Record<string, string>> = {
  not_found: tr("Request not found."),
  not_pending: tr("This request has already been decided."),
  pending_expired: tr(
    "The request expired (15 minutes without an answer). Atlas has to ask again.",
  ),
  invalid_decision: tr("Invalid decision."),
  invalid_minutes: tr("The window lasts between 1 minute and 2 hours."),
  scope_wider_than_requested: tr("You cannot give more than Atlas asked for."),
  invalid_accounts: tr("Choose an account."),
  account_not_allowed: tr("That account is not open to Atlas."),
  invalid_scope: tr("Choose headers only or content."),
  invalid_note: tr("Note too long."),
  no_mail_key: tr("Atlas has no active mail key (Settings › Keys)."),
  not_open: tr("This window is already closed."),
};

function reasonFailure(reason: string | undefined, fallback: string): Failure {
  const message = reason === undefined ? undefined : REASON_MESSAGES[reason];
  if (message === undefined) return fail("internal_error", fallback);
  return fail(reason === "not_found" ? "not_found" : "validation_failed", message);
}

/** The functions answer `{ ok, reason?, … }` as jsonb. */
const rpcAnswer = z.looseObject({
  ok: z.boolean(),
  reason: z.string().optional(),
  status: z.string().optional(),
  expires_at: z.string().optional(),
});

/* -------------------------------------------------------------------------- */
/* Reads                                                                      */
/* -------------------------------------------------------------------------- */

const GRANT_COLUMNS =
  "id, status, scope, minutes, reason, opened_by, requested_at, pending_until, decided_via, decided_at, opened_at, expires_at, closed_at, closed_reason, account_ids, headers_listed, bodies_read, drafts_saved";

type Client = Awaited<ReturnType<typeof createClient>>;

interface GrantRow {
  id: string;
  status: string;
  scope: string;
  minutes: number;
  reason: string | null;
  opened_by: string;
  requested_at: string;
  pending_until: string;
  decided_via: string | null;
  decided_at: string | null;
  opened_at: string | null;
  expires_at: string | null;
  closed_at: string | null;
  closed_reason: string | null;
  account_ids: string[];
  headers_listed: number;
  bodies_read: number;
  drafts_saved: number;
}

async function accountsById(
  supabase: Client,
  ids: readonly string[],
): Promise<Map<string, { label: string; email: string }> | null> {
  if (ids.length === 0) return new Map();
  const { data, error } = await supabase
    .from("mail_accounts")
    .select("id, label, email")
    .in("id", [...new Set(ids)]);
  if (error !== null) return null;
  return new Map((data ?? []).map((a) => [a.id, { label: a.label, email: a.email }]));
}

function toView(
  row: GrantRow,
  accounts: ReadonlyMap<string, { label: string; email: string }>,
): MailGrantView {
  const refs: MailAccountRef[] = row.account_ids.map((id) => {
    const a = accounts.get(id);
    return { id, label: a?.label ?? null, email: a?.email ?? null };
  });
  return {
    id: row.id,
    status: row.status as MailGrantStatus,
    scope: row.scope as MailGrantScope,
    minutes: row.minutes,
    reason: row.reason,
    openedBy: row.opened_by === "owner" ? "owner" : "atlas",
    requestedAt: row.requested_at,
    pendingUntil: row.pending_until,
    decidedVia: row.decided_via,
    decidedAt: row.decided_at,
    openedAt: row.opened_at,
    expiresAt: row.expires_at,
    closedAt: row.closed_at,
    closedReason: row.closed_reason,
    accounts: refs,
    headersListed: row.headers_listed,
    bodiesRead: row.bodies_read,
    draftsSaved: row.drafts_saved,
  };
}

async function viewsOf(
  supabase: Client,
  rows: readonly GrantRow[],
): Promise<MailGrantView[] | null> {
  const accounts = await accountsById(
    supabase,
    rows.flatMap((r) => r.account_ids),
  );
  return accounts === null ? null : rows.map((r) => toView(r, accounts));
}

export type MailRequestsResult =
  { readonly ok: true; readonly requests: readonly MailGrantView[] } | Failure;

/** Atlas's requests still waiting (at most one: the database allows one pending per key). */
export async function listMailRequests(now: Date = new Date()): Promise<MailRequestsResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("mail_grants")
    .select(GRANT_COLUMNS)
    .eq("status", "pending")
    .gt("pending_until", now.toISOString())
    .order("requested_at", { ascending: true })
    .limit(10);
  if (error !== null) return fail("internal_error", READ_FAILED);
  const views = await viewsOf(supabase, (data ?? []) as GrantRow[]);
  return views === null ? fail("internal_error", READ_FAILED) : { ok: true, requests: views };
}

export type MailRequestResult = { readonly ok: true; readonly request: MailGrantView } | Failure;

/** One request or window, whatever its state (the decision page shows a decided one read-only). */
export async function getMailRequest(id: string): Promise<MailRequestResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("not_found", REASON_MESSAGES.not_found!);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("mail_grants")
    .select(GRANT_COLUMNS)
    .eq("id", parsed.data)
    .maybeSingle();
  if (error !== null) return fail("internal_error", READ_FAILED);
  if (data === null) return fail("not_found", REASON_MESSAGES.not_found!);
  const views = await viewsOf(supabase, [data as GrantRow]);
  return views === null || views[0] === undefined
    ? fail("internal_error", READ_FAILED)
    : { ok: true, request: views[0] };
}

/** Is there a live key Atlas could read mail with? (`mail_grant_open` would say `no_mail_key`.) */
async function readHasMailKey(supabase: Client): Promise<boolean | null> {
  const { data, error } = await supabase
    .from("api_keys")
    .select("agent_id, mandate_id, suspended_at")
    .contains("scopes", ["mail:read"])
    .is("revoked_at", null);
  if (error !== null) return null;
  const live = (data ?? []).filter(
    (k) => k.mandate_id === null && k.suspended_at === null && k.agent_id !== null,
  );
  if (live.length === 0) return false;
  const { data: agents, error: agentsError } = await supabase
    .from("agents")
    .select("id, slug, active")
    .in(
      "id",
      live.map((k) => k.agent_id as string),
    );
  if (agentsError !== null) return null;
  return (agents ?? []).some((a) => a.slug === "atlas" && a.active);
}

export type AtlasMailStateResult = { readonly ok: true; readonly state: AtlasMailState } | Failure;

async function loadState(supabase: Client, now: Date): Promise<AtlasMailState | null> {
  const [accountsRes, allowedRes, openRes, pendingRes, hasMailKey] = await Promise.all([
    supabase.from("mail_accounts").select("id, label, email, sort_order").order("sort_order"),
    supabase.from("mail_agent_accounts").select("account_id"),
    supabase
      .from("mail_grants")
      .select(GRANT_COLUMNS)
      .eq("status", "open")
      .gt("expires_at", now.toISOString())
      .order("expires_at", { ascending: true })
      .limit(20),
    supabase
      .from("mail_grants")
      .select(GRANT_COLUMNS)
      .eq("status", "pending")
      .gt("pending_until", now.toISOString())
      .order("requested_at", { ascending: true })
      .limit(1),
    readHasMailKey(supabase),
  ]);
  if (
    accountsRes.error !== null ||
    allowedRes.error !== null ||
    openRes.error !== null ||
    pendingRes.error !== null ||
    hasMailKey === null
  ) {
    return null;
  }
  const allowed = new Set((allowedRes.data ?? []).map((r) => r.account_id));
  const all = accountsRes.data ?? [];
  const byId = new Map(all.map((a) => [a.id, { label: a.label, email: a.email }]));
  const windows = ((openRes.data ?? []) as GrantRow[]).map((r) => toView(r, byId));
  const pendingRow = ((pendingRes.data ?? []) as GrantRow[])[0];
  return {
    hasMailKey,
    accounts: all.map((a) => ({
      id: a.id,
      label: a.label,
      email: a.email,
      allowed: allowed.has(a.id),
    })),
    windows,
    pending: pendingRow === undefined ? null : toView(pendingRow, byId),
  };
}

/** Correio › Contas: the accounts, which ones Atlas may be given, the open windows, the request. */
export async function getAtlasMailState(now: Date = new Date()): Promise<AtlasMailStateResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const state = await loadState(await createClient(), now);
  return state === null ? fail("internal_error", READ_FAILED) : { ok: true, state };
}

export interface MailSentinela {
  readonly state: AtlasMailState;
  /** The latest calls, newest first (UIDs are not shown: counts and outcomes only). */
  readonly uses: readonly MailUseView[];
}

export type MailSentinelaResult = { readonly ok: true; readonly data: MailSentinela } | Failure;

/** Sentinela: the state above plus the last 30 calls, allowed and refused. */
export async function getMailSentinela(now: Date = new Date()): Promise<MailSentinelaResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const supabase = await createClient();
  const [state, usesRes, keyRes] = await Promise.all([
    loadState(supabase, now),
    supabase
      .from("mail_grant_uses")
      .select("id, at, api_key_id, account_id, action, messages, outcome, reason, repeats")
      .order("at", { ascending: false })
      .limit(30),
    supabase
      .from("api_keys")
      .select("id, agent_id")
      .contains("scopes", ["mail:read"])
      .is("revoked_at", null),
  ]);
  if (state === null || usesRes.error !== null || keyRes.error !== null) {
    return fail("internal_error", READ_FAILED);
  }
  // The mail key is the only key the database lets hold mail:read; any other key on a row is not
  // Atlas's (the sentinel's critical rule). A revoked Atlas key's old rows read as "outra chave".
  const mailKeys = new Set((keyRes.data ?? []).map((k) => k.id));
  const labels = new Map(state.accounts.map((a) => [a.id, a.label]));
  const uses: MailUseView[] = (usesRes.data ?? []).map((u) => ({
    id: u.id,
    at: u.at,
    accountLabel: u.account_id === null ? null : (labels.get(u.account_id) ?? null),
    action: u.action as MailUseView["action"],
    messages: u.messages,
    outcome: u.outcome === "allowed" ? "allowed" : "refused",
    reason: u.reason,
    repeats: u.repeats,
    fromAtlas: u.api_key_id !== null && mailKeys.has(u.api_key_id),
  }));
  return { ok: true, data: { state, uses } };
}

/* -------------------------------------------------------------------------- */
/* Changes (admin + fresh OTP)                                                */
/* -------------------------------------------------------------------------- */

/**
 * ADR-0026 D10 — the request's message from torrelume's bot shows the app's decision ("Já
 * decidido na app") and loses its buttons at once, not at the next poll. Best effort, never throws;
 * nothing without the bot's token.
 */
async function settleBotMessage(grantId: string): Promise<void> {
  await settleAfterAppDecision(() => {
    const config = torrelumeBotConfig();
    return config === null ? null : { db: createServiceClient(), config };
  }, grantId);
}

function revalidateAll(): void {
  revalidatePath("/approvals");
  revalidatePath("/correio");
  revalidatePath("/sentinela");
}

const minutesSchema = z.number().int().min(1).max(MAIL_WINDOW_MAX_MINUTES);
const scopeSchema = z.enum(["headers", "content"]);

const decideSchema = z.strictObject({
  grantId: uuidSchema,
  allow: z.boolean(),
  minutes: minutesSchema.optional(),
  scope: scopeSchema.optional(),
});
export type DecideMailRequestInput = z.input<typeof decideSchema>;

export type DecideMailResult =
  | {
      readonly ok: true;
      readonly status: "open" | "refused";
      readonly expiresAt: string | null;
    }
  | Failure;

/**
 * Allow or refuse Atlas's request. Allowing opens the window now, for `minutes` (default: as asked)
 * with the requested scope or a narrower one; the function refuses a wider scope or > 2 hours.
 */
export async function decideMailRequest(input: DecideMailRequestInput): Promise<DecideMailResult> {
  const gate = await requireFreshAdmin();
  if (!gate.ok) return fail("unauthorized", gate.message);
  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) return fail("validation_failed", tr("Invalid decision."));
  const { grantId, allow, minutes, scope } = parsed.data;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("mail_grant_decide", {
    p_grant_id: grantId,
    p_allow: allow,
    ...(allow && minutes !== undefined ? { p_minutes: minutes } : {}),
    ...(allow && scope !== undefined ? { p_scope: scope } : {}),
  });
  if (error !== null) return fail("internal_error", tr("Could not record the decision."));
  const answer = rpcAnswer.safeParse(data);
  if (!answer.success) return fail("internal_error", tr("Could not record the decision."));
  if (!answer.data.ok) {
    return reasonFailure(answer.data.reason, tr("Could not record the decision."));
  }
  await settleBotMessage(grantId);
  revalidateAll();
  return {
    ok: true,
    status: answer.data.status === "open" ? "open" : "refused",
    expiresAt: answer.data.expires_at ?? null,
  };
}

const accessSchema = z.strictObject({ accountId: uuidSchema, allowed: z.boolean() });
export type SetAtlasAccountAccessInput = z.input<typeof accessSchema>;
export type SimpleResult = { readonly ok: true } | Failure;

/** Let Atlas be given windows on one account, or take that back (effective at its next call). */
export async function setAtlasAccountAccess(
  input: SetAtlasAccountAccessInput,
): Promise<SimpleResult> {
  const gate = await requireFreshAdmin();
  if (!gate.ok) return fail("unauthorized", gate.message);
  const parsed = accessSchema.safeParse(input);
  if (!parsed.success) return fail("validation_failed", tr("Invalid account."));

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("mail_account_set_atlas_access", {
    p_account_id: parsed.data.accountId,
    p_allowed: parsed.data.allowed,
  });
  if (error !== null) return fail("internal_error", tr("Could not change Atlas's access."));
  const answer = rpcAnswer.safeParse(data);
  if (!answer.success) return fail("internal_error", tr("Could not change Atlas's access."));
  if (!answer.data.ok) {
    return answer.data.reason === "not_found"
      ? fail("not_found", tr("Account not found."))
      : fail("internal_error", tr("Could not change Atlas's access."));
  }
  revalidateAll();
  return { ok: true };
}

const openSchema = z.strictObject({
  accountId: uuidSchema,
  scope: scopeSchema.default("headers"),
  minutes: minutesSchema.default(MAIL_WINDOW_DEFAULT_MINUTES),
});
export type OpenMailWindowInput = z.input<typeof openSchema>;
export type OpenMailWindowResult =
  { readonly ok: true; readonly grantId: string; readonly expiresAt: string | null } | Failure;

/** "Deixar o Atlas ler…": a window the owner opens himself, on one allowed account. */
export async function openMailWindow(input: OpenMailWindowInput): Promise<OpenMailWindowResult> {
  const gate = await requireFreshAdmin();
  if (!gate.ok) return fail("unauthorized", gate.message);
  const parsed = openSchema.safeParse(input);
  if (!parsed.success) return fail("validation_failed", tr("Invalid window."));

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("mail_grant_open", {
    p_account_ids: [parsed.data.accountId],
    p_scope: parsed.data.scope,
    p_minutes: parsed.data.minutes,
  });
  if (error !== null) return fail("internal_error", tr("Could not open the window."));
  const answer = z
    .looseObject({
      ok: z.boolean(),
      reason: z.string().optional(),
      grant_id: z.string().optional(),
      expires_at: z.string().optional(),
    })
    .safeParse(data);
  if (!answer.success) return fail("internal_error", tr("Could not open the window."));
  if (!answer.data.ok || answer.data.grant_id === undefined) {
    return reasonFailure(answer.data.reason, tr("Could not open the window."));
  }
  revalidateAll();
  return { ok: true, grantId: answer.data.grant_id, expiresAt: answer.data.expires_at ?? null };
}

/**
 * "Fechar": closes an open window (or refuses a waiting request), then sends the closing line at
 * once instead of waiting for the timer. The line is best-effort: the window is closed either way,
 * and the timer would claim it if this send never ran.
 */
export async function closeMailWindow(grantId: string): Promise<SimpleResult> {
  const gate = await requireFreshAdmin();
  if (!gate.ok) return fail("unauthorized", gate.message);
  const parsed = uuidSchema.safeParse(grantId);
  if (!parsed.success) return fail("validation_failed", tr("Invalid window."));

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("mail_grant_close", { p_grant_id: parsed.data });
  if (error !== null) return fail("internal_error", tr("Could not close the window."));
  const answer = rpcAnswer.safeParse(data);
  if (!answer.success) return fail("internal_error", tr("Could not close the window."));
  if (!answer.data.ok) return reasonFailure(answer.data.reason, tr("Could not close the window."));

  // A waiting request refused here: its Telegram message (part d) loses its buttons now.
  if (answer.data.status === "refused") await settleBotMessage(parsed.data);
  if (answer.data.status === "closed") {
    try {
      await sendClosingLines({
        db: createServiceClient(),
        telegram: {
          botToken: process.env.TELEGRAM_BOT_TOKEN,
          chatId: process.env.TELEGRAM_ADMIN_CHAT_ID,
        },
      });
    } catch {
      log("warn", "mail.closing_after_close_failed", { error: "claim" });
    }
  }
  revalidateAll();
  return { ok: true };
}
