"use server";

/**
 * ADR-0028 D4 — "Agendados" in Correio: the scheduled messages still waiting, being
 * sent, or held (late or refused), and what the owner can do with them: "Enviar agora", "Editar",
 * "Cancelar". Scheduling itself is `POST /api/mail/send` with `sendAt` (attachments go over 1 MB).
 *
 * The list is read with the owner's session (RLS: admin only). Every change starts with a conditional
 * update on the row's status, so a run of the timer, a second tab or a double click can never send
 * or cancel a message twice; the stored `.eml` is read and deleted with the service role (the
 * bucket has no policy, ADR-0028 D7).
 */
import { tr } from "@/i18n/mail";
import { uuidSchema } from "@/lib/contracts/common";
import { loadMailCredentials } from "@/lib/mail/accounts";
import { mailActionError } from "@/lib/mail/action-error";
import { saveDraft } from "@/lib/mail/imap";
import {
  OUTBOX_OPEN,
  claimRow,
  deliverClaimed,
  downloadStored,
  removeStored,
  scheduleWarning,
  toDraftRaw,
} from "@/lib/mail/outbox";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getAdminUser } from "@/lib/supabase/session";

import type { ActionError, ActionErrorCode } from "./projects";

const UNAUTHORIZED = tr("Admin session required.");
const TAKEN = tr("This message is already being sent or is no longer scheduled.");

type Failure = { readonly ok: false; readonly error: ActionError };
const fail = (code: ActionErrorCode, message: string): Failure => ({
  ok: false,
  error: { code, message },
});

export interface ScheduledMessage {
  readonly id: string;
  readonly accountId: string;
  readonly sendAt: string;
  readonly status: "queued" | "sending" | "failed";
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  readonly sizeBytes: number;
  readonly reason: string | null;
}

export type ScheduledListResult =
  | {
      readonly ok: true;
      readonly messages: readonly ScheduledMessage[];
      /** Why the waiting ones will not go by themselves; null when the outbox job runs. */
      readonly warning: string | null;
    }
  | Failure;
export type ScheduleWarningResult =
  { readonly ok: true; readonly warning: string | null } | Failure;
export type SendNowResult = { readonly ok: true; readonly note: string } | Failure;
export type EditScheduledResult =
  | {
      readonly ok: true;
      /** Where the message now is in Drafts; `uid` null when the server could not say. */
      readonly ref: { accountId: string; mailbox: string; uid: number | null };
    }
  | Failure;

/** Waiting, going and held messages, soonest first. */
export async function listScheduled(): Promise<ScheduledListResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("mail_outbox")
    .select(
      "id, account_id, send_at, status, to_addrs, cc_addrs, bcc_addrs, subject, size_bytes, reason",
    )
    .in("status", [...OUTBOX_OPEN])
    .order("send_at")
    .limit(200);
  if (error !== null) return fail("internal_error", tr("Could not read the scheduled messages."));
  const waiting = (data ?? []).some((r) => r.status === "queued");
  return {
    ok: true,
    warning: waiting ? await scheduleWarning(createServiceClient(), new Date()) : null,
    messages: (data ?? []).map((r) => ({
      id: r.id,
      accountId: r.account_id,
      sendAt: r.send_at,
      status: r.status as ScheduledMessage["status"],
      to: r.to_addrs,
      cc: r.cc_addrs,
      bcc: r.bcc_addrs,
      subject: r.subject,
      sizeBytes: r.size_bytes,
      reason: r.reason,
    })),
  };
}

/** What "Agendar envio" says before anything is written: null when the outbox job runs. */
export async function getScheduleWarning(): Promise<ScheduleWarningResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  return { ok: true, warning: await scheduleWarning(createServiceClient(), new Date()) };
}

/** "Enviar agora": a waiting or held message goes at once (dated now). */
export async function sendScheduledNow(id: string): Promise<SendNowResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid message."));
  const db = createServiceClient();
  try {
    const row = await claimRow(db, parsed.data, new Date(), {
      from: ["queued", "failed"],
      dueOnly: false,
    });
    if (!row) return fail("not_found", TAKEN);
    const delivered = await deliverClaimed(
      {
        db,
        now: () => new Date(),
        telegram: { botToken: undefined, chatId: undefined },
      },
      row,
      { tellOwner: false },
    );
    if (delivered.status === "failed") return fail("internal_error", delivered.reason);
    const { rejected, appendError } = delivered.result;
    const notes = [
      rejected.length > 0
        ? tr("Message sent, but the server refused: {value}.", { value: rejected.join(", ") })
        : tr("Message sent."),
      appendError ? tr("No copy in Sent: {appendError}", { appendError }) : null,
    ];
    return { ok: true, note: notes.filter(Boolean).join(" ") };
  } catch {
    return fail("internal_error", tr("Could not send the message."));
  }
}

/** "Cancelar": the message will not go; its stored copy is deleted. */
export async function cancelScheduled(id: string): Promise<{ readonly ok: true } | Failure> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid message."));
  const db = createServiceClient();
  const { data: before, error: readError } = await db
    .from("mail_outbox")
    .select("storage_path")
    .eq("id", parsed.data)
    .in("status", ["queued", "failed"])
    .maybeSingle();
  if (readError !== null) return fail("internal_error", tr("Could not cancel."));
  if (!before) return fail("not_found", TAKEN);
  const { data, error } = await db
    .from("mail_outbox")
    .update({ status: "cancelled", storage_path: null })
    .eq("id", parsed.data)
    .in("status", ["queued", "failed"])
    .select("id");
  if (error !== null) return fail("internal_error", tr("Could not cancel."));
  if (!data || data.length === 0) return fail("not_found", TAKEN);
  await removeStored(db, before.storage_path);
  return { ok: true };
}

/**
 * "Editar": the message leaves the outbox for the account's Drafts folder (as one of torrelume's
 * drafts, Bcc kept), where the composer opens it to be scheduled again. Cancelled first, so the
 * timer cannot send it meanwhile; put back as it was when the draft cannot be saved.
 */
export async function editScheduled(id: string): Promise<EditScheduledResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid message."));
  const db = createServiceClient();
  const { data: row, error: readError } = await db
    .from("mail_outbox")
    .select("*")
    .eq("id", parsed.data)
    .in("status", ["queued", "failed"])
    .maybeSingle();
  if (readError !== null) return fail("internal_error", tr("Could not open the message."));
  if (!row || !row.storage_path) return fail("not_found", TAKEN);

  const { data: held, error: holdError } = await db
    .from("mail_outbox")
    .update({ status: "cancelled" })
    .eq("id", row.id)
    .eq("status", row.status)
    .select("id");
  if (holdError !== null) return fail("internal_error", tr("Could not open the message."));
  if (!held || held.length === 0) return fail("not_found", TAKEN);

  try {
    const account = await loadMailCredentials(row.account_id);
    const raw = await downloadStored(db, row.storage_path);
    const saved = await saveDraft(account, toDraftRaw(raw, row.bcc_addrs), row.message_id, null);
    await db.from("mail_outbox").update({ storage_path: null }).eq("id", row.id);
    await removeStored(db, row.storage_path);
    return { ok: true, ref: { accountId: row.account_id, mailbox: saved.mailbox, uid: saved.uid } };
  } catch (err) {
    await db
      .from("mail_outbox")
      .update({ status: row.status })
      .eq("id", row.id)
      .eq("status", "cancelled");
    const error = mailActionError(err);
    return fail(error.code === "not_found" ? "not_found" : "internal_error", error.message);
  }
}
