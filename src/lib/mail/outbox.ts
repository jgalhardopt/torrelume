import { tr } from "@/i18n/mail";
import "server-only";

/**
 * ADR-0028 D4 + A5 — scheduled sending. The message is built once when the owner schedules
 * it (`buildRawMessage`, as a send) and kept until it goes: a `mail_outbox` row and the raw `.eml`
 * in the private bucket `mail-outbox`. `POST /api/cron/mail-outbox` runs every minute:
 *
 *   1. a row `sending` for over 10 min (the app restarted mid-send) → `failed`, never sent again
 *      by itself: SMTP may already have taken it;
 *   2. a row `queued` more than 24 h late (the server was off) → `failed` ("atrasada");
 *   3. each due row is claimed alone (`status = 'queued'` → `sending`), sent over SMTP with the
 *      stored envelope (Bcc lives there, not in the message), marked `sent`, filed in Sent, and its
 *      `.eml` deleted. An SMTP refusal → `failed` with the reason; the `.eml` stays so the owner can
 *      "Enviar agora" or "Cancelar".
 *
 * The app does not run that route by itself. Every call leaves a heartbeat, and scheduling warns first
 * when there is none (`scheduleWarning`).
 *
 * Every move to `failed` sends the owner one Telegram line (Atlas's bot); a Telegram failure never
 * changes a row. The route logs counts only, never an address or a subject.
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { requireWebhookSecret } from "@/lib/auth/api-keys";
import { ApiError, toApiError } from "@/lib/auth/errors";
import type { ErrorEnvelope } from "@/lib/contracts/common";
import type { Database, Tables } from "@/lib/db/types";
import { recordBeat, runnerState, type RunnerState } from "@/lib/cron/heartbeat";
import { log } from "@/lib/log";
import { sendTelegramMessage, type FetchLike } from "@/lib/telegram/client";

import { loadMailCredentials } from "./accounts";
import { MailError, toMailError } from "./errors";
import { buildRawMessage, sendRaw } from "./smtp";
import type { MailCredentials, SendInput, SendResult } from "./types";
import { momentPhrase } from "./when";

type Db = SupabaseClient<Database>;
export type OutboxRow = Tables<"mail_outbox">;

export const OUTBOX_BUCKET = "mail-outbox";
/** Later than this after `send_at`, a message is held as "atrasada" instead of sent. */
export const LATE_LIMIT_MS = 24 * 60 * 60 * 1000;
/** A row still `sending` after this was interrupted (the app restarted mid-send). */
export const STUCK_AFTER_MS = 10 * 60 * 1000;
/** Due rows one run takes; the rest wait a minute. Fits the unit's timeout at 30 s per send. */
export const CRON_BATCH = 5;
/** How far ahead a message may be scheduled. */
export const MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;

export const LATE_REASON = tr("Late: the send was set for more than 24 hours ago.");
export const STUCK_REASON = tr(
  "Sending was interrupted. Check Sent to see if the message went out before sending it again.",
);
const OPEN_STATUSES = ["queued", "sending", "failed"] as const;

/** `send_at` must be in the future and at most a year away. */
export function checkSendAt(sendAt: Date, now: Date): string | null {
  if (Number.isNaN(sendAt.getTime())) return tr("Invalid send date.");
  if (sendAt.getTime() <= now.getTime()) return tr("That time has passed.");
  if (sendAt.getTime() - now.getTime() > MAX_AHEAD_MS) return tr("Up to one year ahead.");
  return null;
}

function headerBlock(raw: Buffer): { head: string; rest: string } {
  // latin1 maps each byte to one code unit and back: the body's bytes are left exactly as built.
  const text = raw.toString("latin1");
  const match = /\r?\n\r?\n/.exec(text);
  return match
    ? { head: text.slice(0, match.index), rest: text.slice(match.index) }
    : { head: text, rest: "" };
}

/**
 * The top-level `Date` header set to `date` (ADR-0028 A5): a message goes out dated when it went,
 * also when it is sent early ("Enviar agora") or late. Only the message's own header block changes.
 */
export function restampDate(raw: Buffer, date: Date): Buffer {
  const { head, rest } = headerBlock(raw);
  const stamp = `Date: ${date.toUTCString().replace("GMT", "+0000")}`;
  const re = /^Date:[^\r\n]*(?:\r?\n[ \t][^\r\n]*)*/im;
  const next = re.test(head) ? head.replace(re, stamp) : `${stamp}\r\n${head}`;
  return Buffer.from(next + rest, "latin1");
}

const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

/**
 * "Editar": the stored message as one of torrelume's drafts — the `X-Torrelume-Draft` mark (ADR-0028 D3)
 * and its Bcc back as a header, so continuing it keeps them.
 */
export function toDraftRaw(raw: Buffer, bcc: readonly string[]): Buffer {
  const clean = bcc.filter((a) => ADDRESS.test(a));
  const extra = `X-Torrelume-Draft: 1\r\n${clean.length > 0 ? `Bcc: ${clean.join(", ")}\r\n` : ""}`;
  return Buffer.concat([Buffer.from(extra, "latin1"), raw]);
}

export function storagePath(accountId: string, id: string): string {
  return `${accountId}/${id}.eml`;
}

/**
 * Builds the message as a send would (Date = `sendAt`), stores the `.eml`, then the row. A failed
 * insert removes the file again. Throws `MailError`.
 */
export async function scheduleMessage(
  db: Db,
  account: MailCredentials,
  input: SendInput,
  sendAt: Date,
): Promise<{ id: string; messageId: string; sendAt: string }> {
  if (input.accountId !== account.id) {
    throw new MailError("invalid", tr("The message does not belong to this account."));
  }
  const built = await buildRawMessage(account, input, { date: sendAt });
  const id = randomUUID();
  const path = storagePath(account.id, id);
  const bucket = db.storage.from(OUTBOX_BUCKET);
  const uploaded = await bucket.upload(path, built.raw, {
    contentType: "message/rfc822",
    upsert: false,
  });
  if (uploaded.error) {
    throw new MailError("server_error", tr("Could not save the scheduled message."));
  }
  const list = (l: string[] | undefined) => (l ?? []).map((a) => a.trim()).filter(Boolean);
  const { error } = await db.from("mail_outbox").insert({
    id,
    account_id: account.id,
    send_at: sendAt.toISOString(),
    to_addrs: list(input.to),
    cc_addrs: list(input.cc),
    bcc_addrs: list(input.bcc),
    envelope_to: built.envelope.to,
    subject: input.subject
      .replace(/[\r\n]+/g, " ")
      .trim()
      .slice(0, 998),
    message_id: built.messageId,
    storage_path: path,
    size_bytes: built.raw.byteLength,
  });
  if (error !== null) {
    await bucket.remove([path]).catch(() => undefined);
    throw new MailError("server_error", tr("Could not schedule the message."));
  }
  return { id, messageId: built.messageId, sendAt: sendAt.toISOString() };
}

export async function downloadStored(db: Db, path: string): Promise<Buffer> {
  const { data, error } = await db.storage.from(OUTBOX_BUCKET).download(path);
  if (error !== null || !data) {
    throw new MailError("not_found", tr("The saved copy of the message no longer exists."));
  }
  return Buffer.from(await data.arrayBuffer());
}

export async function removeStored(db: Db, path: string | null): Promise<void> {
  if (!path) return;
  const { error } = await db.storage.from(OUTBOX_BUCKET).remove([path]);
  if (error !== null) log("warn", "mail.outbox_remove_failed", { error: "storage" });
}

// ── Is anything sending them? ──────────────────────────────────────────────────────────────────

/** What the owner is told before scheduling while nothing calls the outbox route; null when it runs. */
export function runnerWarning(state: RunnerState): string | null {
  if (state.running) return null;
  if (state.reason === "no_secret") {
    return tr(
      "Nothing sends scheduled messages on this server yet: CRON_SECRET is not set, so the outbox job cannot run. The message would stay in Scheduled.",
    );
  }
  if (state.reason === "stopped" && state.lastRunAt !== null) {
    return tr(
      "Scheduled messages are not being sent: the outbox job last ran on {when}. The message stays in Scheduled until it runs again.",
      { when: momentPhrase(state.lastRunAt) },
    );
  }
  return tr(
    "Nothing sends scheduled messages on this server yet: the outbox job (/api/cron/mail-outbox, every minute) has never run. The message would stay in Scheduled.",
  );
}

/** `runnerWarning` for this moment. */
export async function scheduleWarning(db: Db, now: Date): Promise<string | null> {
  return runnerWarning(await runnerState(db, "mail-outbox", now));
}

// ── Sending ────────────────────────────────────────────────────────────────────────────────────

export interface OutboxDeps {
  readonly db: Db;
  readonly now: () => Date;
  /** Defaults to `loadMailCredentials` (Vault). */
  readonly credentials?: (accountId: string) => Promise<MailCredentials>;
  /** Defaults to `sendRaw` (SMTP, then the copy in Sent). */
  readonly send?: typeof sendRaw;
  readonly telegram: {
    readonly botToken: string | undefined;
    readonly chatId: string | undefined;
    readonly fetch?: FetchLike;
  };
}

function whom(row: Pick<OutboxRow, "to_addrs" | "cc_addrs" | "envelope_to">): string {
  const all = row.to_addrs.length > 0 ? row.to_addrs : row.envelope_to;
  const first = all[0] ?? "?";
  return all.length > 1 ? tr("{first} and {value} more", { first, value: all.length - 1 }) : first;
}

/** The owner's Telegram line for a message that did not go. */
export function failureText(
  row: Pick<OutboxRow, "subject" | "send_at" | "to_addrs" | "cc_addrs" | "envelope_to">,
  reason: string,
): string {
  const subject = row.subject.trim() === "" ? tr("(no subject)") : row.subject;
  return tr(
    '✉️ Mail: the scheduled message "{subject}" to {row} ({send_at}) was not sent. {reason} In Mail › Scheduled: send now or cancel.',
    { subject, row: whom(row), send_at: momentPhrase(row.send_at), reason },
  );
}

/**
 * The owner's Telegram line for a scheduled message that went, but not wholly: recipients the server
 * refused, or no copy in Sent. Null when it all went well. ("Enviar agora" says it on screen.)
 */
export function partialText(
  row: Pick<OutboxRow, "subject" | "send_at" | "to_addrs" | "cc_addrs" | "envelope_to">,
  result: Pick<SendResult, "rejected" | "appendError">,
): string | null {
  const notes = [
    result.rejected.length > 0
      ? tr("The server refused: {value}.", { value: result.rejected.join(", ") })
      : null,
    result.appendError
      ? tr("No copy in Sent: {appendError}", { appendError: result.appendError })
      : null,
  ].filter(Boolean);
  if (notes.length === 0) return null;
  const subject = row.subject.trim() === "" ? tr("(no subject)") : row.subject;
  return tr('✉️ Mail: the scheduled message "{subject}" to {row} ({send_at}) was sent. {value}', {
    subject,
    row: whom(row),
    send_at: momentPhrase(row.send_at),
    value: notes.join(" "),
  });
}

async function notify(deps: OutboxDeps, text: string): Promise<boolean> {
  const sent = await sendTelegramMessage(
    { chatId: deps.telegram.chatId ?? "", text },
    {
      botToken: deps.telegram.botToken,
      ...(deps.telegram.fetch === undefined ? {} : { fetch: deps.telegram.fetch }),
    },
  );
  if (!sent.ok) log("warn", "mail.outbox_telegram_failed", { error: sent.error ?? "?" });
  return sent.ok;
}

export type DeliverResult =
  | { readonly status: "sent"; readonly result: SendResult }
  | { readonly status: "failed"; readonly reason: string };

/**
 * Sends a row this caller has already claimed (`status = 'sending'`): the stored bytes, dated now,
 * to the stored envelope. Marks `sent` before deleting the `.eml` (a failed delete leaves a file,
 * never a message sent twice). On a refusal: `failed` + reason + Telegram (when `tellOwner`).
 */
export async function deliverClaimed(
  deps: OutboxDeps,
  row: OutboxRow,
  opts: { tellOwner: boolean },
): Promise<DeliverResult> {
  let result: SendResult;
  try {
    if (!row.storage_path) throw new MailError("not_found", tr("The saved copy no longer exists."));
    const account = await (deps.credentials ?? loadMailCredentials)(row.account_id);
    const raw = await downloadStored(deps.db, row.storage_path);
    result = await (deps.send ?? sendRaw)(account, {
      raw: restampDate(raw, deps.now()),
      messageId: row.message_id,
      envelope: { from: account.email, to: row.envelope_to },
    });
  } catch (err) {
    const reason = toMailError(err).message.slice(0, 500);
    const { error } = await deps.db
      .from("mail_outbox")
      .update({ status: "failed", reason })
      .eq("id", row.id)
      .eq("status", "sending");
    if (error !== null) log("warn", "mail.outbox_mark_failed", { error: "db" });
    if (opts.tellOwner) await notify(deps, failureText(row, reason));
    return { status: "failed", reason };
  }
  const { error } = await deps.db
    .from("mail_outbox")
    .update({
      status: "sent",
      sent_at: deps.now().toISOString(),
      storage_path: null,
      reason: result.appendError
        ? tr("Sent; no copy in Sent: {appendError}", { appendError: result.appendError })
        : null,
    })
    .eq("id", row.id)
    .eq("status", "sending");
  if (error !== null) {
    // Sent but not marked: the row stays `sending` and becomes "interrompida" in 10 min; the file
    // is kept so nothing is lost. Never re-sent by itself.
    log("warn", "mail.outbox_mark_sent_failed", { error: "db" });
    return { status: "sent", result };
  }
  await removeStored(deps.db, row.storage_path);
  return { status: "sent", result };
}

/**
 * Takes one row for sending: `queued` (or, for "Enviar agora", also `failed`) → `sending`.
 * Null when another run, "Enviar agora" or "Cancelar" took it first.
 */
export async function claimRow(
  db: Db,
  id: string,
  now: Date,
  opts: { from: readonly ("queued" | "failed")[]; dueOnly: boolean },
): Promise<OutboxRow | null> {
  let query = db
    .from("mail_outbox")
    .update({ status: "sending", claimed_at: now.toISOString(), reason: null })
    .eq("id", id)
    .in("status", [...opts.from]);
  if (opts.dueOnly) query = query.lte("send_at", now.toISOString());
  const { data, error } = await query.select("*");
  if (error !== null) throw new Error("mail outbox: claim failed");
  return data?.[0] ?? null;
}

export interface OutboxCounts {
  due: number;
  sent: number;
  failed: number;
  late: number;
  stuck: number;
}

const zero = (): OutboxCounts => ({ due: 0, sent: 0, failed: 0, late: 0, stuck: 0 });
const ROW_FOR_TEXT = "id, subject, send_at, to_addrs, cc_addrs, envelope_to";

/** One cron run: interrupted sends, late messages, then up to `CRON_BATCH` due ones. */
export async function runOutbox(deps: OutboxDeps): Promise<OutboxCounts> {
  const counts = zero();
  const now = deps.now();

  const stuck = await deps.db
    .from("mail_outbox")
    .update({ status: "failed", reason: STUCK_REASON })
    .eq("status", "sending")
    .lt("claimed_at", new Date(now.getTime() - STUCK_AFTER_MS).toISOString())
    .select(ROW_FOR_TEXT);
  if (stuck.error !== null) throw new Error("mail outbox: stuck update failed");
  for (const row of stuck.data ?? []) {
    counts.stuck += 1;
    await notify(deps, failureText(row, STUCK_REASON));
  }

  const late = await deps.db
    .from("mail_outbox")
    .update({ status: "failed", reason: LATE_REASON })
    .eq("status", "queued")
    .lt("send_at", new Date(now.getTime() - LATE_LIMIT_MS).toISOString())
    .select(ROW_FOR_TEXT);
  if (late.error !== null) throw new Error("mail outbox: late update failed");
  for (const row of late.data ?? []) {
    counts.late += 1;
    await notify(deps, failureText(row, LATE_REASON));
  }

  const due = await deps.db
    .from("mail_outbox")
    .select("id")
    .eq("status", "queued")
    .lte("send_at", now.toISOString())
    .order("send_at")
    .limit(CRON_BATCH);
  if (due.error !== null) throw new Error("mail outbox: due query failed");
  for (const { id } of due.data ?? []) {
    const row = await claimRow(deps.db, id, deps.now(), { from: ["queued"], dueOnly: true });
    if (!row) continue;
    counts.due += 1;
    const delivered = await deliverClaimed(deps, row, { tellOwner: true });
    if (delivered.status === "failed") {
      counts.failed += 1;
      continue;
    }
    counts.sent += 1;
    const partial = partialText(row, delivered.result);
    if (partial) await notify(deps, partial);
  }
  return counts;
}

/** The rows "Agendados" lists: waiting, going, or held for the owner. */
export const OUTBOX_OPEN = OPEN_STATUSES;

// ── Cron route ─────────────────────────────────────────────────────────────────────────────────

export interface OutboxRunLock {
  running: boolean;
}
const processLock: OutboxRunLock = { running: false };

export interface OutboxCronOutcome {
  readonly status: number;
  readonly body: OutboxCounts | ErrorEnvelope;
  readonly log: {
    route: "cron.mail-outbox";
    status: number;
    error: string | null;
    busy?: boolean;
  } & Partial<OutboxCounts>;
}

function runFailed(): OutboxCronOutcome {
  return {
    status: 500,
    body: ApiError.internal("mail outbox run failed").toEnvelope(),
    log: { route: "cron.mail-outbox", status: 500, error: "run_failed" },
  };
}

/**
 * `POST /api/cron/mail-outbox`: `X-Cron-Secret`, then one run at a time (torrelume is one Node
 * process; the unit gives up on the request before the route ends, so the next minute's call can
 * arrive mid-run: it answers zeros). `deps` is built after the secret check.
 */
export async function handleMailOutboxCron(
  input: { cronSecret: string | undefined; deps: () => OutboxDeps; lock?: OutboxRunLock },
  request: Request,
): Promise<OutboxCronOutcome> {
  try {
    if (!input.cronSecret) throw ApiError.internal("CRON_SECRET is not configured");
    requireWebhookSecret(request.headers.get("X-Cron-Secret"), input.cronSecret);
  } catch (error) {
    const apiError = toApiError(error);
    return {
      status: apiError.status,
      body: apiError.toEnvelope(),
      log: { route: "cron.mail-outbox", status: apiError.status, error: apiError.code },
    };
  }
  // Every authenticated call shows that something runs this job, a call that finds one working too.
  let deps: OutboxDeps;
  try {
    deps = input.deps();
  } catch {
    return runFailed();
  }
  await recordBeat(deps.db, "mail-outbox", deps.now());
  const lock = input.lock ?? processLock;
  if (lock.running) {
    const counts = zero();
    return {
      status: 200,
      body: counts,
      log: { route: "cron.mail-outbox", status: 200, error: null, busy: true, ...counts },
    };
  }
  lock.running = true;
  try {
    const counts = await runOutbox(deps);
    return {
      status: 200,
      body: counts,
      log: { route: "cron.mail-outbox", status: 200, error: null, ...counts },
    };
  } catch {
    return runFailed();
  } finally {
    lock.running = false;
  }
}
