"use server";

/**
 * ADR-0027 A2, ADR-0028 A6 — the links between the agenda, Correio and the people:
 *
 *   - an agenda event's participants (`calendar_event_contacts`, migration 110) and what was
 *     logged about it ("Como correu?" goes through `logInteraction` with `calendar_event_id`);
 *   - "Associar a projeto" on a Correio message: the project suggested from the sender, the email
 *     interaction (headers only, read from the mail server here, never taken from the browser),
 *     the links shown on the message, unlinking, and opening a linked email from a project.
 *
 * The house shape (`./crm.ts`): the admin gate, Zod, the cookie-backed client so RLS has its say,
 * fixed Portuguese messages (the database's own text goes to the log through `dbErrorMessage`).
 * Participants are never invitation attendees: the calendar service never sees them.
 */
import { langTag } from "@/i18n/config";
import { tr } from "@/i18n/crm";
import { z } from "zod";

import { uuidSchema } from "@/lib/contracts/common";
import {
  matchContacts,
  ownAddresses,
  suggestProjects,
  writeEmailLink,
  type MatchedContact,
} from "@/lib/crm/email-link";
import {
  counterpartAddresses,
  emailDirection,
  normaliseMessageId,
  plainAddress,
  suggestionAddresses,
  type ProjectSuggestion,
} from "@/lib/crm/links";
import { dbErrorMessage } from "@/lib/db/error-message";
import { loadMailCredentials } from "@/lib/mail/accounts";
import { mailActionError } from "@/lib/mail/action-error";
import { fetchEnvelope } from "@/lib/mail/envelope";
import { locateMessage } from "@/lib/mail/imap";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser, getPerson } from "@/lib/supabase/session";

import type { ContactHit } from "./crm";
import type { ActionError, ActionErrorCode, ActionResult } from "./projects";

const UNAUTHORIZED = tr("Admin session required.");
const READ_FAILED = tr("Could not read the data.");

type Failure = { readonly ok: false; readonly error: ActionError };
const fail = (code: ActionErrorCode, message: string): Failure => ({
  ok: false,
  error: { code, message },
});

const messageRefSchema = z.object({
  accountId: uuidSchema,
  mailbox: z.string().min(1).max(1000),
  uid: z.number().int().min(1).max(4_294_967_295),
});
export type LinkMessageRef = z.input<typeof messageRefSchema>;

const messageIdSchema = z
  .string()
  .max(998)
  .regex(/^<[^<>\s]+>$/);

/* -------------------------------------------------------------------------- */
/* read shapes                                                                */
/* -------------------------------------------------------------------------- */

export interface PickerProject {
  readonly id: string;
  readonly name: string;
}

export interface EventMeeting {
  readonly id: string;
  readonly occurred_at: string;
  readonly subject: string | null;
  readonly summary_md: string | null;
  readonly project_id: string | null;
}

export interface EmailProjectLink {
  readonly interaction_id: string;
  readonly project_id: string;
  readonly project_name: string;
}

export type PickerProjectsResult =
  { readonly ok: true; readonly projects: readonly PickerProject[] } | Failure;
export type EventLinksResult =
  | {
      readonly ok: true;
      readonly participants: readonly ContactHit[];
      readonly meetings: readonly EventMeeting[];
    }
  | Failure;
export type SuggestResult =
  | {
      readonly ok: true;
      readonly projects: readonly ProjectSuggestion[];
      readonly contacts: readonly Pick<MatchedContact, "id" | "name">[];
    }
  | Failure;
export type EmailLinksResult =
  { readonly ok: true; readonly links: readonly EmailProjectLink[] } | Failure;
export type LinkEmailResult =
  | {
      readonly ok: true;
      readonly id: string;
      /** False when the email was already linked to that project (nothing new was written). */
      readonly created: boolean;
    }
  | Failure;
export type LocateLinkedResult =
  | { readonly ok: true; readonly ref: { accountId: string; mailbox: string; uid: number } }
  | Failure;

/* -------------------------------------------------------------------------- */
/* projects for a picker                                                      */
/* -------------------------------------------------------------------------- */

/** Every project that is not archived, by name: the picker's full list. */
export async function listPickerProjects(): Promise<PickerProjectsResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projects")
    .select("id, name")
    .neq("status", "archived")
    .order("name");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return { ok: true, projects: data ?? [] };
}

/* -------------------------------------------------------------------------- */
/* 1 — agenda participants                                                    */
/* -------------------------------------------------------------------------- */

/** An event's participants (by name) and the meetings logged against it (newest first). */
export async function listEventLinks(eventId: string): Promise<EventLinksResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(eventId);
  if (!parsed.success) return fail("validation_failed", tr("Invalid event."));

  const supabase = await createClient();
  const [people, talks] = await Promise.all([
    supabase
      .from("calendar_event_contacts")
      .select(
        "contacts(id, name, job_title, organizations(name), contact_emails(email, is_primary))",
      )
      .eq("event_id", parsed.data),
    supabase
      .from("interactions")
      .select("id, occurred_at, subject, summary_md, project_id")
      .eq("calendar_event_id", parsed.data)
      .order("occurred_at", { ascending: false })
      .limit(20),
  ]);
  if (people.error !== null) return fail("internal_error", dbErrorMessage(people.error));
  if (talks.error !== null) return fail("internal_error", dbErrorMessage(talks.error));

  const participants: ContactHit[] = (people.data ?? [])
    .map((row) => row.contacts)
    .filter((c): c is NonNullable<typeof c> => c !== null)
    .map((c) => {
      const emails = c.contact_emails ?? [];
      const primary = emails.find((e) => e.is_primary) ?? emails[0];
      return {
        id: c.id,
        name: c.name,
        job_title: c.job_title,
        organization_name: c.organizations?.name ?? null,
        email: primary?.email ?? null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, langTag()));
  return { ok: true, participants, meetings: talks.data ?? [] };
}

const participantsSchema = z.object({
  event: uuidSchema,
  // The meeting form takes at most 20 people (`logInteractionSchema.contact_ids`).
  contacts: z.array(uuidSchema).min(1).max(20),
});

/** Add people to an event (already there = fine). Never mailed: they are not attendees. */
export async function addEventParticipants(
  eventId: string,
  contactIds: readonly string[],
): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = participantsSchema.safeParse({ event: eventId, contacts: contactIds });
  if (!parsed.success) return fail("validation_failed", tr("Invalid participants."));
  const supabase = await createClient();
  const { error } = await supabase.from("calendar_event_contacts").upsert(
    [...new Set(parsed.data.contacts)].map((contact_id) => ({
      event_id: parsed.data.event,
      contact_id,
    })),
    { onConflict: "event_id,contact_id", ignoreDuplicates: true },
  );
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return { ok: true };
}

/** Take a person off an event. Meetings already logged keep them. */
export async function removeEventParticipant(
  eventId: string,
  contactId: string,
): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const ids = z.object({ e: uuidSchema, c: uuidSchema }).safeParse({ e: eventId, c: contactId });
  if (!ids.success) return fail("validation_failed", tr("Invalid participant."));
  const supabase = await createClient();
  const { error } = await supabase
    .from("calendar_event_contacts")
    .delete()
    .eq("event_id", ids.data.e)
    .eq("contact_id", ids.data.c);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* 2 — Correio: "Associar a projeto"                                          */
/* -------------------------------------------------------------------------- */

const addressesSchema = z.object({
  from: z.string().max(320).nullable(),
  recipients: z.array(z.string().max(320)).max(100).default([]),
});

/**
 * The projects to offer for a message, from its addresses (the sender; the recipients when the owner
 * sent it). Nothing is stored, so the addresses the panel already shows are enough here.
 */
export async function suggestProjectsForEmail(
  input: z.input<typeof addressesSchema>,
): Promise<SuggestResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = addressesSchema.safeParse(input);
  if (!parsed.success) return fail("validation_failed", tr("Invalid addresses."));
  const supabase = await createClient();
  try {
    const own = await ownAddresses(supabase);
    const recipients = parsed.data.recipients
      .map(plainAddress)
      .filter((a): a is string => a !== null);
    const found = await suggestProjects(
      supabase,
      suggestionAddresses(plainAddress(parsed.data.from), recipients, own),
    );
    return {
      ok: true,
      projects: found.projects,
      contacts: found.contacts.map(({ id, name }) => ({ id, name })),
    };
  } catch {
    return fail("internal_error", READ_FAILED);
  }
}

/** The projects a message is linked to (by its Message-ID). */
export async function listEmailLinks(messageId: string): Promise<EmailLinksResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  // The stored shape (`<…>`), whatever the parser handed the panel.
  const parsed = messageIdSchema.safeParse(normaliseMessageId(messageId) ?? "");
  if (!parsed.success) return { ok: true, links: [] };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("interactions")
    .select("id, project_id, projects(name)")
    .eq("kind", "email")
    .eq("mail_message_id", parsed.data)
    .not("project_id", "is", null);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return {
    ok: true,
    links: (data ?? []).flatMap((row) =>
      row.project_id === null
        ? []
        : [
            {
              interaction_id: row.id,
              project_id: row.project_id,
              project_name: row.projects?.name ?? tr("Project"),
            },
          ],
    ),
  };
}

/**
 * "Associar a projeto": the message's headers are read from the mail server (ENVELOPE, no body),
 * the people are matched by address, and the email interaction is written (ADR-0027 D4). The same
 * email on the same project a second time answers `created: false` and writes nothing.
 */
export async function linkEmailToProject(
  ref: LinkMessageRef,
  projectId: string,
): Promise<LinkEmailResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsedRef = messageRefSchema.safeParse(ref);
  const parsedProject = uuidSchema.safeParse(projectId);
  if (!parsedRef.success) return fail("validation_failed", tr("Invalid message."));
  if (!parsedProject.success) return fail("validation_failed", tr("Invalid project."));
  const { accountId, mailbox, uid } = parsedRef.data;

  let envelope;
  try {
    const account = await loadMailCredentials(accountId);
    envelope = await fetchEnvelope(account, mailbox, uid);
  } catch (err) {
    const error = mailActionError(err);
    return fail(error.code, error.message);
  }
  if (envelope === null) return fail("not_found", tr("This message is no longer in this folder."));
  const messageId = normaliseMessageId(envelope.messageId);
  if (messageId === null) {
    return fail("validation_failed", tr("This message has no Message-ID and cannot be linked."));
  }

  const supabase = await createClient();
  let contactIds: string[];
  let direction: "in" | "out";
  try {
    const own = await ownAddresses(supabase);
    direction = emailDirection(envelope.from, own);
    const people = await matchContacts(
      supabase,
      counterpartAddresses(envelope.from, envelope.recipients, own),
    );
    contactIds = people.map((c) => c.id);
  } catch {
    return fail("internal_error", READ_FAILED);
  }

  const written = await writeEmailLink(supabase, {
    projectId: parsedProject.data,
    accountId,
    messageId,
    mailbox,
    uid,
    from: envelope.from,
    subject: envelope.subject,
    date: envelope.date,
    direction,
    contactIds,
    createdBy: "owner",
  });
  if (!written.ok) return fail("internal_error", dbErrorMessage(written.error));
  return { ok: true, id: written.id, created: written.created };
}

/** Take a linked email off its project (the email itself is untouched). */
export async function unlinkEmail(interactionId: string): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(interactionId);
  if (!parsed.success) return fail("validation_failed", tr("Invalid link."));
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("interactions")
    .delete()
    .eq("id", parsed.data)
    .eq("kind", "email")
    .select("id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("This link no longer exists."));
  return { ok: true };
}

/**
 * Where a linked email is now, to open it in Correio from a project: the stored folder and UID if
 * they still hold it, else a search by Message-ID (`locateMessage`). The hint on the
 * interaction is updated when the message has moved.
 */
export async function locateLinkedEmail(interactionId: string): Promise<LocateLinkedResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(interactionId);
  if (!parsed.success) return fail("validation_failed", tr("Invalid link."));
  const supabase = await createClient();
  const { data: row, error } = await supabase
    .from("interactions")
    .select("mail_account_id, mail_message_id, mail_mailbox, mail_uid")
    .eq("id", parsed.data)
    .eq("kind", "email")
    .maybeSingle();
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if (row === null) return fail("not_found", tr("This link no longer exists."));
  if (row.mail_account_id === null || row.mail_message_id === null) {
    return fail("not_found", tr("This message's account is no longer in Mail."));
  }
  try {
    const account = await loadMailCredentials(row.mail_account_id);
    const found = await locateMessage(account, row.mail_message_id, {
      mailbox: row.mail_mailbox ?? "INBOX",
      uid: row.mail_uid ?? 1,
    });
    if (found === null) return fail("not_found", tr("This message is no longer in this account."));
    if (found.mailbox !== row.mail_mailbox || found.uid !== row.mail_uid) {
      await supabase
        .from("interactions")
        .update({
          mail_mailbox: found.mailbox.length <= 200 ? found.mailbox : null,
          mail_uid: found.uid,
        })
        .eq("id", parsed.data);
    }
    return { ok: true, ref: { accountId: row.mail_account_id, ...found } };
  } catch (err) {
    const mailError = mailActionError(err);
    return fail(mailError.code, mailError.message);
  }
}
