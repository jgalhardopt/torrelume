"use server";

/**
 * ADR-0028 D5 — Correio tags, admin side. Tags live in torrelume (`mail_tags`,
 * `mail_message_tags`, migration 107), never on the mail server. A tagged message is keyed by its
 * account and Message-ID; the row keeps the headers needed to list it (sender, subject, date) and
 * where it was (folder + UID) as a hint. Never the body.
 *
 * The house shape: admin gate, Zod, the cookie-backed client (RLS has its say), fixed messages.
 */
import { tr } from "@/i18n/mail";
import { z } from "zod";

import { uuidSchema } from "@/lib/contracts/common";
import { dbErrorMessage } from "@/lib/db/error-message";
import { loadMailCredentials } from "@/lib/mail/accounts";
import { mailActionError } from "@/lib/mail/action-error";
import { locateMessage } from "@/lib/mail/imap";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";

import type { ActionError, ActionErrorCode, ActionResult } from "./projects";

const UNAUTHORIZED = tr("Admin session required.");

type Failure = { readonly ok: false; readonly error: ActionError };
const fail = (code: ActionErrorCode, message: string): Failure => ({
  ok: false,
  error: { code, message },
});

export interface MailTag {
  readonly id: string;
  readonly name: string;
  /** How many messages carry it. */
  readonly count: number;
}

/** One tagged message as stored: enough to list it and to find it again. */
export interface TaggedMessage {
  readonly accountId: string;
  readonly messageId: string;
  readonly mailbox: string;
  readonly uid: number;
  readonly fromAddr: string | null;
  readonly fromName: string | null;
  readonly subject: string | null;
  readonly sentAt: string | null;
}

export type TagsResult = { readonly ok: true; readonly tags: readonly MailTag[] } | Failure;
export type TagResult = { readonly ok: true; readonly tag: MailTag } | Failure;
export type TagMapResult =
  { readonly ok: true; readonly byMessage: Readonly<Record<string, readonly string[]>> } | Failure;
export type TaggedListResult =
  { readonly ok: true; readonly messages: readonly TaggedMessage[] } | Failure;
export type LocateResult =
  | { readonly ok: true; readonly ref: { accountId: string; mailbox: string; uid: number } }
  | Failure;

const nameSchema = z
  .string()
  .trim()
  .min(1, tr("Name the tag."))
  .max(40, tr("Name too long."))
  .refine((v) => !/[\r\n]/.test(v), tr("Invalid name."));
const messageIdSchema = z
  .string()
  .max(998)
  .regex(/^<[^<>\s]+>$/, tr("Message without Message-ID."));

const taggedSchema = z.object({
  accountId: uuidSchema,
  messageId: messageIdSchema,
  mailbox: z.string().min(1).max(1000),
  uid: z.number().int().min(1).max(4_294_967_295),
  fromAddr: z.string().max(320).nullable().default(null),
  fromName: z.string().max(200).nullable().default(null),
  subject: z.string().max(998).nullable().default(null),
  sentAt: z.iso.datetime({ offset: true }).nullable().default(null),
});
export type TagTarget = z.input<typeof taggedSchema>;

/** Every tag, by name, with how many messages carry it. */
export async function listMailTags(): Promise<TagsResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("mail_tags")
    .select("id, name, mail_message_tags(count)")
    .order("name");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return {
    ok: true,
    tags: (data ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      count: (row.mail_message_tags as unknown as { count: number }[] | null)?.[0]?.count ?? 0,
    })),
  };
}

export async function createMailTag(name: string): Promise<TagResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = nameSchema.safeParse(name);
  if (!parsed.success)
    return fail("validation_failed", parsed.error.issues[0]?.message ?? tr("Invalid name."));
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("mail_tags")
    .insert({ name: parsed.data })
    .select("id, name")
    .maybeSingle();
  if (error?.code === "23505")
    return fail("validation_failed", tr('The tag "{data}" already exists.', { data: parsed.data }));
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if (data === null) return fail("internal_error", tr("Could not create the tag."));
  return { ok: true, tag: { ...data, count: 0 } };
}

export async function renameMailTag(id: string, name: string): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const idParsed = uuidSchema.safeParse(id);
  const parsed = nameSchema.safeParse(name);
  if (!idParsed.success) return fail("validation_failed", tr("Invalid tag."));
  if (!parsed.success)
    return fail("validation_failed", parsed.error.issues[0]?.message ?? tr("Invalid name."));
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("mail_tags")
    .update({ name: parsed.data })
    .eq("id", idParsed.data)
    .select("id");
  if (error?.code === "23505")
    return fail("validation_failed", tr('The tag "{data}" already exists.', { data: parsed.data }));
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Tag not found."));
  return { ok: true };
}

/** Delete a tag; its links go with it (cascade), the messages stay where they are. */
export async function deleteMailTag(id: string): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid tag."));
  const supabase = await createClient();
  const { error } = await supabase.from("mail_tags").delete().eq("id", parsed.data);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return { ok: true };
}

/** Put a tag on a message (headers kept for listing). Tagging twice is not an error. */
export async function tagMessage(target: TagTarget, tagId: string): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = taggedSchema.safeParse(target);
  const tag = uuidSchema.safeParse(tagId);
  if (!parsed.success)
    return fail("validation_failed", parsed.error.issues[0]?.message ?? tr("Invalid message."));
  if (!tag.success) return fail("validation_failed", tr("Invalid tag."));
  const v = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.from("mail_message_tags").upsert(
    {
      account_id: v.accountId,
      message_id: v.messageId,
      tag_id: tag.data,
      mailbox: v.mailbox,
      uid: v.uid,
      from_addr: v.fromAddr,
      from_name: v.fromName,
      subject: v.subject,
      sent_at: v.sentAt,
    },
    { onConflict: "account_id,message_id,tag_id" },
  );
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return { ok: true };
}

export async function untagMessage(
  accountId: string,
  messageId: string,
  tagId: string,
): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const ids = z
    .object({ a: uuidSchema, m: messageIdSchema, t: uuidSchema })
    .safeParse({ a: accountId, m: messageId, t: tagId });
  if (!ids.success) return fail("validation_failed", tr("Invalid tag."));
  const supabase = await createClient();
  const { error } = await supabase
    .from("mail_message_tags")
    .delete()
    .eq("account_id", ids.data.a)
    .eq("message_id", ids.data.m)
    .eq("tag_id", ids.data.t);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return { ok: true };
}

/** The tag ids of each listed message, keyed `<accountId> <Message-ID>` (at most 500 messages). */
export async function tagsForMessages(
  refs: readonly { accountId: string; messageId: string }[],
): Promise<TagMapResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = z
    .array(z.object({ accountId: uuidSchema, messageId: messageIdSchema }))
    .max(500)
    .safeParse(refs);
  if (!parsed.success) return fail("validation_failed", tr("Invalid list."));
  if (parsed.data.length === 0) return { ok: true, byMessage: {} };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("mail_message_tags")
    .select("account_id, message_id, tag_id")
    .in("message_id", [...new Set(parsed.data.map((r) => r.messageId))]);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  const wanted = new Set(parsed.data.map((r) => `${r.accountId} ${r.messageId}`));
  const byMessage: Record<string, string[]> = {};
  for (const row of data ?? []) {
    const key = `${row.account_id} ${row.message_id}`;
    if (!wanted.has(key)) continue;
    (byMessage[key] ??= []).push(row.tag_id);
  }
  return { ok: true, byMessage };
}

/** The messages carrying one tag, newest first, from the stored headers (≤ 200). */
export async function listTaggedMessages(tagId: string): Promise<TaggedListResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(tagId);
  if (!parsed.success) return fail("validation_failed", tr("Invalid tag."));
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("mail_message_tags")
    .select("account_id, message_id, mailbox, uid, from_addr, from_name, subject, sent_at")
    .eq("tag_id", parsed.data)
    .order("sent_at", { ascending: false, nullsFirst: false })
    .limit(200);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return {
    ok: true,
    messages: (data ?? []).map((row) => ({
      accountId: row.account_id,
      messageId: row.message_id,
      mailbox: row.mailbox,
      uid: row.uid,
      fromAddr: row.from_addr,
      fromName: row.from_name,
      subject: row.subject,
      sentAt: row.sent_at,
    })),
  };
}

/**
 * Where a tagged message is now (it may have been moved since it was tagged): the stored folder
 * and UID if they still hold it, else a search by Message-ID. The stored hint is updated.
 */
export async function locateTaggedMessage(target: {
  accountId: string;
  messageId: string;
  mailbox: string;
  uid: number;
}): Promise<LocateResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = taggedSchema
    .pick({ accountId: true, messageId: true, mailbox: true, uid: true })
    .safeParse(target);
  if (!parsed.success) return fail("validation_failed", tr("Invalid message."));
  const v = parsed.data;
  try {
    const account = await loadMailCredentials(v.accountId);
    const found = await locateMessage(account, v.messageId, { mailbox: v.mailbox, uid: v.uid });
    if (found === null) return fail("not_found", tr("This message is no longer in this account."));
    if (found.mailbox !== v.mailbox || found.uid !== v.uid) {
      const supabase = await createClient();
      await supabase
        .from("mail_message_tags")
        .update({ mailbox: found.mailbox, uid: found.uid })
        .eq("account_id", v.accountId)
        .eq("message_id", v.messageId);
    }
    return { ok: true, ref: { accountId: v.accountId, ...found } };
  } catch (err) {
    const error = mailActionError(err);
    return { ok: false, error: { code: error.code, message: error.message } };
  }
}
