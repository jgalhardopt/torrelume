"use server";

/**
 * ADR-0027 — people and conversations, admin side: a project's "Pessoas" and
 * "Conversas" sections and the "Registar chamada" form.
 *
 * The house shape (`./notes.ts`): the admin gate, Zod over the input (`src/lib/crm/schema.ts`,
 * normalising before it checks), the cookie-backed client so RLS has its say, and a fixed author
 * (`created_by = 'owner'`, `source` only `text` / `voice`, never `ai_summary_md`, D5).
 *
 * Migration 103 has no function, so a write that spans tables is several requests. Each one is
 * ordered so a failure leaves nothing half-made that the owner would have to clean up:
 *   - a new person: the contact, then their emails, then the project link; if the emails or the
 *     link fail, the contact is deleted again;
 *   - a person's emails: the new ones are inserted before the old ones are deleted, so a failure
 *     leaves a superset, never a person without their address;
 *   - a conversation: the row, then who took part (the row is deleted again if that fails), then
 *     the follow-up task; a failed task keeps the conversation and says so (`warning`).
 * Addresses already owned by someone else are refused up front, naming the owner (D2).
 */
import { langTag, timeZone } from "@/i18n/config";
import { tr } from "@/i18n/crm";
import { z } from "zod";

import { createTask } from "@/actions/tasks";
import { zonedDateTime } from "@/lib/calendar/time";
import { uuidSchema } from "@/lib/contracts/common";
import {
  contactPatchSchema,
  interactionPatchSchema,
  linkContactSchema,
  logInteractionSchema,
  newProjectContactSchema,
  projectContactPatchSchema,
  type ContactPatchInput,
  type LinkContactInput,
  type LogInteractionInput,
  type NewProjectContactInput,
} from "@/lib/crm/schema";
import {
  EMAIL_TAKEN,
  emailsOwnedByOthers,
  fail,
  firstMessage,
  flatten,
  insertContactWithEmails,
  replaceContactEmails,
  UNAUTHORIZED,
  type Failure,
  type Supabase,
} from "@/lib/crm/action-kit";
import { dbErrorMessage } from "@/lib/db/error-message";
import { createClient } from "@/lib/supabase/server";
import { getPerson } from "@/lib/supabase/session";

import type { ActionResult } from "./projects";

/** Follow-up tasks are due at the end of the owner's working day, on the instance's clock. */
const FOLLOW_UP_TIME = "18:00";

/* -------------------------------------------------------------------------- */
/* read shapes                                                                */
/* -------------------------------------------------------------------------- */

export interface PersonEmail {
  readonly email: string;
  readonly is_primary: boolean;
}

export interface ProjectPerson {
  readonly contact_id: string;
  readonly name: string;
  readonly job_title: string | null;
  readonly organization: { readonly id: string; readonly name: string } | null;
  readonly phones: readonly string[];
  readonly emails: readonly PersonEmail[];
  readonly role: string;
  readonly is_primary: boolean;
  readonly archived: boolean;
}

export interface ContactHit {
  readonly id: string;
  readonly name: string;
  readonly job_title: string | null;
  readonly organization_name: string | null;
  readonly email: string | null;
}

export interface ConversationRow {
  readonly id: string;
  readonly kind: "call" | "meeting" | "email" | "message" | "visit";
  readonly direction: "in" | "out" | null;
  readonly occurred_at: string;
  readonly duration_min: number | null;
  readonly outcome: "connected" | "no_answer" | "voicemail" | "busy" | "wrong_number" | null;
  readonly subject: string | null;
  readonly summary_md: string | null;
  readonly ai_summary_md: string | null;
  readonly next_step: string | null;
  readonly next_step_due: string | null;
  readonly follow_up_task_id: string | null;
  readonly mail_from: string | null;
  /** A meeting logged from the agenda ("Como correu?"), or an email's account. */
  readonly calendar_event_id?: string | null;
  readonly mail_account_id?: string | null;
  readonly source: string;
  readonly created_by: string;
  readonly people: readonly { readonly id: string; readonly name: string }[];
  /** The owner kept the call's transcript ("Ver transcrição"). */
  readonly has_transcript?: boolean;
}

export interface ProjectEventRow {
  readonly id: string;
  readonly title: string;
  readonly starts_at: string;
  readonly ends_at: string;
  readonly all_day: boolean;
  /** The zone an all-day event's dates are in; the instance's when absent. */
  readonly timezone?: string;
  readonly location: string | null;
}

export type ListPeopleResult =
  { readonly ok: true; readonly people: readonly ProjectPerson[] } | Failure;
export type SearchContactsResult =
  { readonly ok: true; readonly contacts: readonly ContactHit[] } | Failure;
export type ListConversationsResult =
  | {
      readonly ok: true;
      readonly conversations: readonly ConversationRow[];
      readonly events: readonly ProjectEventRow[];
    }
  | Failure;
export type CreateResult = { readonly ok: true; readonly id: string } | Failure;
export type LogInteractionResult =
  | {
      readonly ok: true;
      readonly id: string;
      readonly taskId: string | null;
      readonly warning?: string;
    }
  | Failure;

/* -------------------------------------------------------------------------- */
/* helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** Clear the project's principal contact (one per project, a partial unique index). */
async function clearPrimary(supabase: Supabase, projectId: string): Promise<string | null> {
  const { error } = await supabase
    .from("project_contacts")
    .update({ is_primary: false })
    .eq("project_id", projectId)
    .eq("is_primary", true);
  return error === null ? null : dbErrorMessage(error);
}

/* -------------------------------------------------------------------------- */
/* 1 — Pessoas                                                                */
/* -------------------------------------------------------------------------- */

/** The people of one project: the principal first, then by name. */
export async function listProjectPeople(projectId: string): Promise<ListPeopleResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(projectId);
  if (!parsed.success) return fail("validation_failed", tr("Invalid project."));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_contacts")
    .select(
      "role, is_primary, contacts(id, name, job_title, phones, archived_at, organizations(id, name), contact_emails(email, is_primary))",
    )
    .eq("project_id", parsed.data);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));

  const people: ProjectPerson[] = [];
  for (const row of data ?? []) {
    const contact = row.contacts;
    if (contact === null) continue;
    const emails = [...(contact.contact_emails ?? [])].sort(
      (a, b) => Number(b.is_primary) - Number(a.is_primary) || a.email.localeCompare(b.email),
    );
    people.push({
      contact_id: contact.id,
      name: contact.name,
      job_title: contact.job_title,
      organization: contact.organizations === null ? null : { ...contact.organizations },
      phones: contact.phones,
      emails,
      role: row.role,
      is_primary: row.is_primary,
      archived: contact.archived_at !== null,
    });
  }
  people.sort(
    (a, b) =>
      Number(b.is_primary) - Number(a.is_primary) || a.name.localeCompare(b.name, langTag()),
  );
  return { ok: true, people };
}

/** People to pick from (name or email contains `query`), archived left out; at most 10. */
export async function searchContacts(query: string): Promise<SearchContactsResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = z.string().trim().min(1).max(80).safeParse(query);
  if (!parsed.success) return { ok: true, contacts: [] };
  // PostgREST pattern: `%` and `_` typed by the owner are literal characters, not wildcards.
  const pattern = `%${parsed.data.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

  const supabase = await createClient();
  const select = "id, name, job_title, organizations(name), contact_emails(email, is_primary)";
  const [byName, byEmail] = await Promise.all([
    supabase
      .from("contacts")
      .select(select)
      .is("archived_at", null)
      .ilike("name", pattern)
      .limit(10),
    supabase
      .from("contact_emails")
      .select("contact_id")
      .ilike("email", pattern.toLowerCase())
      .limit(10),
  ]);
  if (byName.error !== null) return fail("internal_error", dbErrorMessage(byName.error));
  if (byEmail.error !== null) return fail("internal_error", dbErrorMessage(byEmail.error));

  const rows = [...(byName.data ?? [])];
  const seen = new Set(rows.map((row) => row.id));
  const extra = (byEmail.data ?? []).map((row) => row.contact_id).filter((id) => !seen.has(id));
  if (extra.length > 0) {
    const more = await supabase
      .from("contacts")
      .select(select)
      .is("archived_at", null)
      .in("id", extra);
    if (more.error !== null) return fail("internal_error", dbErrorMessage(more.error));
    rows.push(...(more.data ?? []));
  }

  const contacts = rows.slice(0, 10).map((row) => {
    const emails = row.contact_emails ?? [];
    const primary = emails.find((e) => e.is_primary) ?? emails[0];
    return {
      id: row.id,
      name: row.name,
      job_title: row.job_title,
      organization_name: row.organizations?.name ?? null,
      email: primary?.email ?? null,
    };
  });
  return { ok: true, contacts };
}

/** A new person, straight into a project ("Nova pessoa" in Pessoas). */
export async function addNewContactToProject(input: NewProjectContactInput): Promise<CreateResult> {
  const person = await getPerson();
  if (person === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = newProjectContactSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      firstMessage(parsed.error, tr("Invalid person.")),
      flatten(parsed.error),
    );
  }
  const value = parsed.data;
  const supabase = await createClient();

  // Other people cannot delete a card, so nothing could undo a half-made one: the database makes it whole.
  if (person.role === "member") {
    const taken = await emailsOwnedByOthers(supabase, value.emails, null);
    if (taken !== null) return fail("validation_failed", taken, { reason: EMAIL_TAKEN });
    const made = await supabase.rpc("person_new_contact", {
      p_project_id: value.project_id,
      p_name: value.name,
      p_job_title: value.job_title ?? null,
      p_phones: value.phones,
      p_emails: value.emails,
      p_role: value.role,
      p_is_primary: value.is_primary,
    });
    if (made.error === null) return { ok: true, id: made.data };
    return made.error.code === "23505"
      ? fail("validation_failed", tr("One of the emails now belongs to another person."), {
          reason: EMAIL_TAKEN,
        })
      : fail("internal_error", dbErrorMessage(made.error));
  }

  const created = await insertContactWithEmails(
    supabase,
    { name: value.name, job_title: value.job_title ?? null, phones: value.phones },
    value.emails,
  );
  if (!created.ok) return created;
  const { id, undo } = created;

  if (value.is_primary) {
    const cleared = await clearPrimary(supabase, value.project_id);
    if (cleared !== null) return undo(cleared);
  }
  const linked = await supabase.from("project_contacts").insert({
    project_id: value.project_id,
    contact_id: id,
    role: value.role,
    is_primary: value.is_primary,
  });
  if (linked.error !== null) return undo(dbErrorMessage(linked.error));

  return { ok: true, id };
}

/** Someone already in torrelume, into a project (or their role there changed, if already in it). */
export async function linkContact(input: LinkContactInput): Promise<ActionResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = linkContactSchema.safeParse(input);
  if (!parsed.success)
    return fail("validation_failed", firstMessage(parsed.error, tr("Invalid link.")));
  const value = parsed.data;
  const supabase = await createClient();

  if (value.is_primary) {
    const cleared = await clearPrimary(supabase, value.project_id);
    if (cleared !== null) return fail("internal_error", cleared);
  }
  const { error } = await supabase
    .from("project_contacts")
    .upsert(value, { onConflict: "project_id,contact_id" });
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return { ok: true };
}

/** A person's role in the project, or making them the principal contact. */
export async function updateProjectContact(
  projectId: string,
  contactId: string,
  patch: { readonly role?: string; readonly is_primary?: boolean },
): Promise<ActionResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const ids = z.object({ p: uuidSchema, c: uuidSchema }).safeParse({ p: projectId, c: contactId });
  const parsed = projectContactPatchSchema.safeParse(patch);
  if (!ids.success) return fail("validation_failed", tr("Invalid link."));
  if (!parsed.success)
    return fail("validation_failed", firstMessage(parsed.error, tr("Nothing to change.")));
  const supabase = await createClient();

  if (parsed.data.is_primary === true) {
    const cleared = await clearPrimary(supabase, ids.data.p);
    if (cleared !== null) return fail("internal_error", cleared);
  }
  const { data, error } = await supabase
    .from("project_contacts")
    .update(parsed.data)
    .eq("project_id", ids.data.p)
    .eq("contact_id", ids.data.c)
    .select("contact_id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0)
    return fail("not_found", tr("This person is no longer in the project."));
  return { ok: true };
}

/** Take a person out of a project. They stay in torrelume, with their conversations. */
export async function unlinkContact(projectId: string, contactId: string): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return fail("unauthorized", UNAUTHORIZED);
  const ids = z.object({ p: uuidSchema, c: uuidSchema }).safeParse({ p: projectId, c: contactId });
  if (!ids.success) return fail("validation_failed", tr("Invalid link."));
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_contacts")
    .delete()
    .eq("project_id", ids.data.p)
    .eq("contact_id", ids.data.c)
    .select("contact_id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if (person.role === "member" && (data ?? []).length === 0)
    return fail("not_found", tr("This person is no longer in the project."));
  return { ok: true };
}

/**
 * Correct a person: name, job title, phones, emails (the lists are replaced; the first email is
 * the principal) and, from the contact page, organisation, notes and tags.
 */
export async function updateContact(id: string, patch: ContactPatchInput): Promise<ActionResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const idParsed = uuidSchema.safeParse(id);
  const parsed = contactPatchSchema.safeParse(patch);
  if (!idParsed.success) return fail("validation_failed", tr("Invalid person."));
  if (!parsed.success) {
    return fail(
      "validation_failed",
      firstMessage(parsed.error, tr("Invalid person.")),
      flatten(parsed.error),
    );
  }
  const { emails, ...columns } = parsed.data;
  const contactId = idParsed.data;
  const supabase = await createClient();

  if (emails !== undefined) {
    const taken = await emailsOwnedByOthers(supabase, emails, contactId);
    if (taken !== null) return fail("validation_failed", taken);
  }

  const row: {
    name?: string;
    job_title?: string | null;
    phones?: string[];
    organization_id?: string | null;
    notes_md?: string | null;
    tags?: string[];
  } = {};
  if (columns.name !== undefined) row.name = columns.name;
  if (columns.job_title !== undefined) row.job_title = columns.job_title;
  if (columns.phones !== undefined) row.phones = columns.phones;
  // The contact page edits these too.
  if (columns.organization_id !== undefined) row.organization_id = columns.organization_id;
  if (columns.notes_md !== undefined) row.notes_md = columns.notes_md;
  if (columns.tags !== undefined) row.tags = columns.tags;
  if (Object.keys(row).length > 0) {
    const { data, error } = await supabase
      .from("contacts")
      .update(row)
      .eq("id", contactId)
      .select("id");
    if (error !== null) return fail("internal_error", dbErrorMessage(error));
    if ((data ?? []).length === 0) return fail("not_found", tr("Person not found."));
  }

  if (emails !== undefined) {
    // The shared steps of action-kit, which Atlas's PATCH uses too.
    const error = await replaceContactEmails(supabase, contactId, emails);
    if (error !== null) return fail("internal_error", dbErrorMessage(error));
  }
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* 2 — Conversas                                                              */
/* -------------------------------------------------------------------------- */

/** One project's conversations (newest first, ≤ 100) and its calendar events (≤ 50). */
export async function listProjectConversations(
  projectId: string,
): Promise<ListConversationsResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(projectId);
  if (!parsed.success) return fail("validation_failed", tr("Invalid project."));

  const supabase = await createClient();
  const [talks, events] = await Promise.all([
    supabase
      .from("interactions")
      .select(
        "id, kind, direction, occurred_at, duration_min, outcome, subject, summary_md, ai_summary_md, next_step, next_step_due, follow_up_task_id, mail_from, calendar_event_id, mail_account_id, source, created_by, interaction_contacts(contacts(id, name)), interaction_transcripts(interaction_id)",
      )
      .eq("project_id", parsed.data)
      .order("occurred_at", { ascending: false })
      .limit(100),
    supabase
      .from("calendar_events")
      .select("id, title, starts_at, ends_at, all_day, timezone, location")
      .eq("project_id", parsed.data)
      .eq("status", "scheduled")
      .order("starts_at", { ascending: false })
      .limit(50),
  ]);
  if (talks.error !== null) return fail("internal_error", dbErrorMessage(talks.error));
  if (events.error !== null) return fail("internal_error", dbErrorMessage(events.error));

  const conversations: ConversationRow[] = (talks.data ?? []).map((row) => {
    const { interaction_contacts: links, interaction_transcripts: kept, ...rest } = row;
    const people = (links ?? [])
      .map((link) => link.contacts)
      .filter((contact): contact is { id: string; name: string } => contact !== null)
      .sort((a, b) => a.name.localeCompare(b.name, langTag()));
    // A kept call transcript ("Ver transcrição"), read only when asked.
    return {
      ...(rest as Omit<ConversationRow, "people">),
      people,
      has_transcript: kept !== null && kept !== undefined,
    };
  });
  return { ok: true, conversations, events: events.data ?? [] };
}

/**
 * "Registar chamada" (or a meeting, message or visit). See the module header for the order of
 * the writes and what a failure leaves behind.
 */
export async function logInteraction(input: LogInteractionInput): Promise<LogInteractionResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = logInteractionSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      firstMessage(parsed.error, tr("Invalid record.")),
      flatten(parsed.error),
    );
  }
  const value = parsed.data;
  const supabase = await createClient();

  const inserted = await supabase
    .from("interactions")
    .insert({
      kind: value.kind,
      direction: value.direction ?? null,
      occurred_at: value.occurred_at ?? new Date().toISOString(),
      duration_min: value.duration_min ?? null,
      outcome: value.outcome ?? null,
      subject: value.subject ?? null,
      summary_md: value.summary_md ?? null,
      next_step: value.next_step ?? null,
      next_step_due: value.next_step_due ?? null,
      project_id: value.project_id,
      calendar_event_id: value.calendar_event_id,
      source: value.source,
      // Fixed, never taken from the caller (D5): the browser is the owner.
      created_by: "owner",
    })
    .select("id")
    .maybeSingle();
  if (inserted.error !== null) return fail("internal_error", dbErrorMessage(inserted.error));
  if (inserted.data === null) return fail("internal_error", tr("Could not log it. Try again."));
  const id = inserted.data.id;

  if (value.contact_ids.length > 0) {
    const { error } = await supabase
      .from("interaction_contacts")
      .insert(value.contact_ids.map((contact_id) => ({ interaction_id: id, contact_id })));
    if (error !== null) {
      await supabase.from("interactions").delete().eq("id", id);
      return fail("internal_error", dbErrorMessage(error));
    }
  }

  if (!value.create_follow_up || value.next_step === undefined || value.project_id === null) {
    return { ok: true, id, taskId: null };
  }

  const deadline =
    value.next_step_due === undefined
      ? null
      : zonedDateTime(value.next_step_due, FOLLOW_UP_TIME, timeZone()).toISOString();
  const task = await createTask({
    project_id: value.project_id,
    title: value.next_step.slice(0, 200),
    description_md: tr("Follow-up on a conversation logged in Conversations."),
    deadline_at: deadline,
  });
  if (!task.ok) {
    return {
      ok: true,
      id,
      taskId: null,
      warning: tr("Logged, but the task was not created: {message}", {
        message: task.error.message,
      }),
    };
  }
  const linked = await supabase
    .from("interactions")
    .update({ follow_up_task_id: task.id })
    .eq("id", id);
  if (linked.error !== null) {
    return {
      ok: true,
      id,
      taskId: task.id,
      warning: tr("Logged and task created, but the two are not linked."),
    };
  }
  return { ok: true, id, taskId: task.id };
}

/** Correct a conversation's text, time, duration or outcome. Atlas's summary is not editable here. */
export async function updateInteraction(
  id: string,
  patch: z.input<typeof interactionPatchSchema>,
): Promise<ActionResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const idParsed = uuidSchema.safeParse(id);
  const parsed = interactionPatchSchema.safeParse(patch);
  if (!idParsed.success) return fail("validation_failed", tr("Invalid record."));
  if (!parsed.success)
    return fail("validation_failed", firstMessage(parsed.error, tr("Nothing to change.")));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("interactions")
    .update(parsed.data)
    .eq("id", idParsed.data)
    .select("id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Record not found."));
  return { ok: true };
}

/** Remove a conversation. Its follow-up task, if any, stays (it is a task like any other). */
export async function deleteInteraction(id: string): Promise<ActionResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid record."));
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("interactions")
    .delete()
    .eq("id", parsed.data)
    .select("id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Record not found."));
  return { ok: true };
}
