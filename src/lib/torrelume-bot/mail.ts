import { tr } from "@/i18n/atlas";
import "server-only";

/**
 * ADR-0026 D10, A6 — the owner decides Atlas's mail requests with one tap, on torrelume's own
 * bot. Three moments:
 *
 *   1. **Atlas asks** (`POST /api/agent/mail/access` → `notifyMailRequest`): the bot sends the owner one
 *      message (`requestMessage`) with scope-named buttons. Each button's callback_data is
 *      `m1:<nonce>`, 32 random bytes; the database keeps only their SHA-256, bound to the request
 *      and the exact decision, expiring with the request (`mail_grant_bot_issue`).
 *   2. **the owner taps** (`handleCallbackQuery`, from the poller: `poll.ts`): the tap counts only when
 *      it came through torrelume's own `getUpdates` (the token proves the source), the Telegram user is
 *      the owner (`from.id` = `TELEGRAM_ADMIN_CHAT_ID`, configured here, never read from the message) and
 *      the nonce is unused and unexpired with a scope equal to the request's
 *      (`mail_grant_bot_decide`, which decides through the same core as the app). Then the toast,
 *      and the message is edited to the outcome so its buttons go.
 *   3. **Anything else ends the request** (a decision in the app, Recusar on the page, the 15
 *      minutes running out): `settleMailMessages` edits the message the same way, right after the
 *      app's decision and on every poll.
 *
 * Without `TORRELUME_BOT_TOKEN` or `TELEGRAM_ADMIN_CHAT_ID` nothing is sent or polled; the app's own
 * decision page works as before. Logs carry counts and outcome codes, never a nonce, a reason or
 * an address. Atlas never sees a nonce: the Agent API's answers do not change.
 */
import { randomBytes } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Database } from "@/lib/db/types";
import { log } from "@/lib/log";
import type { MailGrantScope, MailGrantStatus, MailGrantView } from "@/lib/mail/atlas-access";

import {
  answerCallbackQuery,
  editMessageText,
  sendMessageWithButtons,
  sendPlainMessage,
  type BotDeps,
  type FetchLike,
  type TelegramCallbackQuery,
  type TelegramUpdate,
} from "./api";
import {
  CALLBACK_PREFIX,
  START_REPLY,
  buttonsFor,
  nonceFromCallbackData,
  outcomeLine,
  requestMessage,
  settledMessage,
  tapToast,
} from "./mail-message";

export interface TorrelumeBotConfig {
  /** `TORRELUME_BOT_TOKEN`: the app's own bot. Never Atlas's bot. */
  readonly token: string;
  /** `TELEGRAM_ADMIN_CHAT_ID`: the owner's private chat, whose id is his Telegram user id. */
  readonly adminChatId: string;
  /** `NEXT_PUBLIC_SITE_URL`, for the link to the decision page; null leaves it out. */
  readonly siteUrl: string | null;
}

/** Null (nothing sent, nothing polled) unless both the token and the owner's chat id are set. */
export function torrelumeBotConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): TorrelumeBotConfig | null {
  const token = env.TORRELUME_BOT_TOKEN?.trim();
  const adminChatId = env.TELEGRAM_ADMIN_CHAT_ID?.trim();
  if (!token || !adminChatId) return null;
  const site = env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, "");
  return { token, adminChatId, siteUrl: site ? site : null };
}

export interface BotRuntime {
  readonly db: SupabaseClient<Database>;
  readonly config: TorrelumeBotConfig;
  readonly fetch?: FetchLike;
  readonly now?: () => Date;
  /** 32 random bytes, base64url (43 characters). Tests pass a fixed sequence. */
  readonly nonce?: () => string;
}

function bot(rt: BotRuntime): BotDeps {
  return rt.fetch === undefined
    ? { token: rt.config.token }
    : { token: rt.config.token, fetch: rt.fetch };
}

const now = (rt: BotRuntime): Date => (rt.now ?? (() => new Date()))();
const newNonce = (): string => randomBytes(32).toString("base64url");

/* -------------------------------------------------------------------------- */
/* The request, read with the service role                                     */
/* -------------------------------------------------------------------------- */

const GRANT_COLUMNS =
  "id, status, scope, minutes, reason, opened_by, requested_at, pending_until, decided_via, decided_at, opened_at, expires_at, closed_at, closed_reason, account_ids, headers_listed, bodies_read, drafts_saved";

/** One request as the decision page shows it (the account labels and addresses the owner gave). */
export async function loadGrantView(
  db: SupabaseClient<Database>,
  grantId: string,
): Promise<MailGrantView | null> {
  const { data, error } = await db
    .from("mail_grants")
    .select(GRANT_COLUMNS)
    .eq("id", grantId)
    .maybeSingle();
  if (error !== null) throw new Error("mail_grants read failed");
  if (data === null) return null;
  const ids = data.account_ids ?? [];
  const accounts = new Map<string, { label: string; email: string }>();
  if (ids.length > 0) {
    const res = await db.from("mail_accounts").select("id, label, email").in("id", ids);
    if (res.error !== null) throw new Error("mail_accounts read failed");
    for (const a of res.data ?? []) accounts.set(a.id, { label: a.label, email: a.email });
  }
  return {
    id: data.id,
    status: data.status as MailGrantStatus,
    scope: data.scope as MailGrantScope,
    minutes: data.minutes,
    reason: data.reason,
    openedBy: data.opened_by === "owner" ? "owner" : "atlas",
    requestedAt: data.requested_at,
    pendingUntil: data.pending_until,
    decidedVia: data.decided_via,
    decidedAt: data.decided_at,
    openedAt: data.opened_at,
    expiresAt: data.expires_at,
    closedAt: data.closed_at,
    closedReason: data.closed_reason,
    accounts: ids.map((id) => {
      const a = accounts.get(id);
      return { id, label: a?.label ?? null, email: a?.email ?? null };
    }),
    headersListed: data.headers_listed,
    bodiesRead: data.bodies_read,
    draftsSaved: data.drafts_saved,
  };
}

/* -------------------------------------------------------------------------- */
/* 1. Atlas asks                                                               */
/* -------------------------------------------------------------------------- */

export type NotifyOutcome =
  "sent" | "not_found" | "not_pending" | "issue_refused" | "telegram_failed" | "record_failed";

const issueAnswer = z.looseObject({ ok: z.boolean(), reason: z.string().optional() });

/**
 * The message with the buttons, for a request Atlas just made. Order: the hashes are stored, then
 * the message goes, then its id is kept for the edit. A failed send leaves unused hashes that
 * lapse with the request; the request itself is untouched (the owner still has the app).
 */
export async function notifyMailRequest(rt: BotRuntime, grantId: string): Promise<NotifyOutcome> {
  const view = await loadGrantView(rt.db, grantId);
  if (view === null) return "not_found";
  if (view.status !== "pending" || view.openedBy !== "atlas") return "not_pending";

  const makeNonce = rt.nonce ?? newNonce;
  const rows = buttonsFor(view.scope).map((row) =>
    row.map((spec) => ({ spec, nonce: makeNonce() })),
  );
  const issued = await rt.db.rpc("mail_grant_bot_issue", {
    p_grant_id: grantId,
    p_buttons: rows
      .flat()
      .map(({ spec, nonce }) =>
        spec.decision === "allow"
          ? { nonce, decision: "allow", minutes: spec.minutes ?? 30 }
          : { nonce, decision: "refuse" },
      ),
  });
  if (issued.error !== null) throw new Error("mail_grant_bot_issue failed");
  const answer = issueAnswer.safeParse(issued.data);
  if (!answer.success || !answer.data.ok) return "issue_refused";

  const sent = await sendMessageWithButtons(bot(rt), {
    chatId: rt.config.adminChatId,
    text: requestMessage(view, rt.config.siteUrl),
    rows: rows.map((row) =>
      row.map(({ spec, nonce }) => ({
        text: spec.label,
        callback_data: `${CALLBACK_PREFIX}${nonce}`,
      })),
    ),
  });
  if (!sent.ok || sent.result?.message_id === undefined) return "telegram_failed";

  const { error } = await rt.db.from("torrelume_bot_messages").insert({
    grant_id: grantId,
    chat_id: Number(rt.config.adminChatId),
    message_id: sent.result.message_id,
  });
  // The buttons still work without this row; only the edit after an app decision is lost.
  return error === null ? "sent" : "record_failed";
}

/**
 * The Agent API's hook (`AgentMailDeps.notifyRequest`): best effort, never throws, never delays
 * Atlas's answer by more than one Telegram call. Logs the outcome code only.
 */
export async function notifyMailRequestSafely(
  runtime: () => BotRuntime | null,
  grantId: string,
): Promise<void> {
  try {
    const rt = runtime();
    if (rt === null) return;
    const outcome = await notifyMailRequest(rt, grantId);
    log(outcome === "sent" ? "info" : "warn", "torrelume_bot.request_notified", { outcome });
  } catch {
    log("warn", "torrelume_bot.request_notified", { outcome: "error" });
  }
}

/* -------------------------------------------------------------------------- */
/* 2. The owner taps                                                                */
/* -------------------------------------------------------------------------- */

export type TapOutcome =
  | "allowed"
  | "refused"
  | "forbidden"
  | "invalid"
  | "not_answerable"
  | "unknown_nonce"
  | "nonce_used"
  | "nonce_expired"
  | "scope_mismatch"
  | "not_pending"
  | "pending_expired"
  | "error";

const decideAnswer = z.looseObject({
  ok: z.boolean(),
  reason: z.string().optional(),
  status: z.string().optional(),
  grant_id: z.string().nullable().optional(),
});

/**
 * One `callback_query` from the poller. Throws only when the database could not be asked (the
 * poller then keeps the update and tries again); every answer, refusals included, is final.
 */
export async function handleCallbackQuery(
  rt: BotRuntime,
  query: TelegramCallbackQuery,
): Promise<TapOutcome> {
  const deps = bot(rt);
  // D10: the owner's Telegram user, configured in torrelume; a forwarded message tapped by anyone else, or
  // a button in another chat, decides nothing and touches no row.
  const admin = rt.config.adminChatId;
  const inAdminChat = query.message === undefined || String(query.message.chat.id) === admin;
  if (String(query.from.id) !== admin || !inAdminChat) {
    await answerCallbackQuery(deps, { callbackQueryId: query.id, text: tr("Not authorized.") });
    return "forbidden";
  }

  const nonce = nonceFromCallbackData(query.data);
  if (nonce === null) {
    await answerCallbackQuery(deps, { callbackQueryId: query.id, text: tr("Invalid button.") });
    return "invalid";
  }

  const { data, error } = await rt.db.rpc("mail_grant_bot_decide", { p_nonce: nonce });
  if (error !== null) throw new Error("mail_grant_bot_decide failed");
  const parsed = decideAnswer.safeParse(data);
  if (!parsed.success) {
    await answerCallbackQuery(deps, {
      callbackQueryId: query.id,
      text: tr("Error. Decide in the app."),
    });
    return "error";
  }
  const answer = parsed.data;
  await answerCallbackQuery(deps, {
    callbackQueryId: query.id,
    text: tapToast({
      ok: answer.ok,
      ...(answer.status === undefined ? {} : { status: answer.status }),
      ...(answer.reason === undefined ? {} : { reason: answer.reason }),
    }),
  });

  // The message now shows what became of the request, whatever this tap did.
  const grantId = answer.grant_id ?? null;
  if (grantId !== null && query.message !== undefined) {
    await settleOne(rt, grantId, {
      chatId: query.message.chat.id,
      messageId: query.message.message_id,
    });
  }

  if (answer.ok) return answer.status === "open" ? "allowed" : "refused";
  switch (answer.reason) {
    case "unknown_nonce":
    case "nonce_used":
    case "nonce_expired":
    case "scope_mismatch":
    case "not_pending":
    case "pending_expired":
      return answer.reason;
    default:
      return "not_answerable";
  }
}

/* -------------------------------------------------------------------------- */
/* 3. The message follows the request                                          */
/* -------------------------------------------------------------------------- */

/**
 * Edits one request's message to its outcome when the request is no longer answerable, and marks
 * it settled. True when the message is (now) final.
 */
async function settleOne(
  rt: BotRuntime,
  grantId: string,
  message: { chatId: number; messageId: number },
): Promise<boolean> {
  const view = await loadGrantView(rt.db, grantId);
  if (view === null) return false;
  const outcome = outcomeLine(view, now(rt));
  if (outcome === null) return false;
  const edited = await editMessageText(bot(rt), {
    chatId: message.chatId,
    messageId: message.messageId,
    text: settledMessage(view, outcome),
  });
  if (!edited.ok) return false;
  await rt.db
    .from("torrelume_bot_messages")
    .update({ settled_at: now(rt).toISOString() })
    .eq("grant_id", grantId)
    .is("settled_at", null);
  return true;
}

export interface SettleCounts {
  readonly settled: number;
  readonly failed: number;
}

/**
 * Every message still showing buttons whose request was decided (in the app or by a tap), refused
 * or lapsed: edit it to the outcome. `grantId` narrows it to one request (right after the app's
 * decision). At least once: the mark comes after the edit, and editing twice is harmless.
 */
export async function settleMailMessages(
  rt: BotRuntime,
  options: { grantId?: string; limit?: number } = {},
): Promise<SettleCounts> {
  let query = rt.db
    .from("torrelume_bot_messages")
    .select("grant_id, chat_id, message_id")
    .is("settled_at", null)
    .order("sent_at", { ascending: true })
    .limit(options.limit ?? 20);
  if (options.grantId !== undefined) query = query.eq("grant_id", options.grantId);
  const { data, error } = await query;
  if (error !== null) throw new Error("torrelume_bot_messages read failed");

  let settled = 0;
  let failed = 0;
  for (const row of data ?? []) {
    const view = await loadGrantView(rt.db, row.grant_id);
    if (view === null || outcomeLine(view, now(rt)) === null) continue;
    const ok = await settleOne(rt, row.grant_id, {
      chatId: row.chat_id,
      messageId: row.message_id,
    });
    if (ok) settled += 1;
    else failed += 1;
  }
  return { settled, failed };
}

/**
 * After the owner decides in the app (or refuses there): the message in Telegram loses its buttons at
 * once instead of at the next poll. Best effort, never throws.
 */
export async function settleAfterAppDecision(
  runtime: () => BotRuntime | null,
  grantId: string,
): Promise<void> {
  try {
    const rt = runtime();
    if (rt === null) return;
    await settleMailMessages(rt, { grantId });
  } catch {
    log("warn", "torrelume_bot.settle_after_app_failed", { error: "settle" });
  }
}

/* -------------------------------------------------------------------------- */
/* Other updates                                                               */
/* -------------------------------------------------------------------------- */

/**
 * `/start` from the owner gets one line back (the go-live check that the bot reaches him); any other
 * message, and anything from anyone else, is ignored: the bot talks to the owner only.
 */
export async function handleMessage(
  rt: BotRuntime,
  message: NonNullable<TelegramUpdate["message"]>,
): Promise<"start" | "ignored"> {
  const fromAdmin =
    message.from !== undefined &&
    String(message.from.id) === rt.config.adminChatId &&
    String(message.chat.id) === rt.config.adminChatId;
  if (!fromAdmin || !message.text?.startsWith("/start")) return "ignored";
  await sendPlainMessage(bot(rt), { chatId: rt.config.adminChatId, text: START_REPLY });
  return "start";
}
