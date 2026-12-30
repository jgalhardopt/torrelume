/**
 * What the people-and-conversations Server Actions share (`src/actions/crm.ts`,
 * `src/actions/contacts.ts`). A `"use server"` module may export only async functions, so the
 * result helpers and the multi-request writes both files make live here, server side only.
 */
import { tr } from "@/i18n/crm";
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

import type { ActionError, ActionErrorCode } from "@/actions/projects";
import { dbErrorMessage } from "@/lib/db/error-message";
import type { Database } from "@/lib/db/types";

export const UNAUTHORIZED = tr("Admin session required.");

export type Failure = { readonly ok: false; readonly error: ActionError };
/**
 * The owner's cookie client (`@/lib/supabase/server`) or the Agent API's service-role
 * client: the email helpers below run on either (RLS decides for the first, the route's scope check
 * for the second).
 */
export type Supabase = SupabaseClient<Database>;

/** What PostgREST answers on a failed write: the code is what callers branch on (23505). */
export interface DbError {
  readonly code?: string;
  readonly message?: string;
}

export const fail = (code: ActionErrorCode, message: string, details?: unknown): Failure => ({
  ok: false,
  error: details === undefined ? { code, message } : { code, message, details },
});

export const flatten = (error: z.ZodError): { fieldErrors: Record<string, string[]> } => ({
  fieldErrors: error.issues.reduce<Record<string, string[]>>((acc, issue) => {
    const key = issue.path.length === 0 ? "_" : issue.path.join(".");
    const bucket = acc[key];
    if (bucket) bucket.push(issue.message);
    else acc[key] = [issue.message];
    return acc;
  }, {}),
});

/** The first message of a Zod failure, for the one-line error the form shows. */
export const firstMessage = (error: z.ZodError, fallback: string): string =>
  error.issues[0]?.message ?? fallback;

/** A validation failure with the first message on top and every field's below. */
export const invalid = (error: z.ZodError, fallback: string): Failure =>
  fail("validation_failed", firstMessage(error, fallback), flatten(error));

export interface EmailOwner {
  readonly email: string;
  readonly contact_id: string;
  readonly name: string | null;
}

/**
 * Who owns each of these addresses today (ADR-0027 D2: one owner per address). The shared read
 * behind `emailsOwnedByOthers` (the forms) and Atlas's 409s.
 */
export async function emailOwners(
  supabase: Supabase,
  emails: readonly string[],
): Promise<{ readonly owners: EmailOwner[]; readonly error: null } | { readonly error: DbError }> {
  if (emails.length === 0) return { owners: [], error: null };
  const { data, error } = await supabase
    .from("contact_emails")
    .select("email, contact_id, contacts(name)")
    .in("email", [...emails]);
  if (error !== null) return { error };
  return {
    owners: (data ?? []).map((row) => ({
      email: row.email,
      contact_id: row.contact_id,
      name: row.contacts?.name ?? null,
    })),
    error: null,
  };
}

/**
 * Addresses in `emails` that already belong to someone other than `self`, as a sentence naming
 * them, or null. The primary key would refuse them anyway; this says who has them (D2).
 */
export async function emailsOwnedByOthers(
  supabase: Supabase,
  emails: readonly string[],
  self: string | null,
): Promise<string | null> {
  const read = await emailOwners(supabase, emails);
  if (read.error !== null) return dbErrorMessage(read.error);
  const taken = read.owners.filter((row) => row.contact_id !== self);
  if (taken.length === 0) return null;
  const first = taken[0]!;
  const owner = first.name ?? tr("another person");
  return tr("The email {email} already belongs to {owner}.", { email: first.email, owner });
}

/**
 * Makes `emails` (the principal first) a person's whole list of addresses. The steps of
 * `updateContact`, shared with Atlas's PATCH: 1. add the new (not principal),
 * 2. no principal for a moment (one per contact), 3. mark the first, 4. drop the removed. Adding
 * comes first so that an address taken meanwhile (23505) changes nothing at all; a
 * failure after 1 leaves a superset, never fewer addresses. Returns the failed step's error, or null.
 * A card its reader may not change gives no error, only no row: that is a refusal too.
 */
export async function replaceContactEmails(
  supabase: Supabase,
  contactId: string,
  emails: readonly string[],
): Promise<DbError | null> {
  const current = await supabase.from("contact_emails").select("email").eq("contact_id", contactId);
  if (current.error !== null) return current.error;
  const had = new Set((current.data ?? []).map((row) => row.email));
  const keep = new Set(emails);

  const steps: Array<() => PromiseLike<{ data?: unknown; error: DbError | null }>> = [];
  const added = emails.filter((email) => !had.has(email));
  if (added.length > 0) {
    steps.push(() =>
      supabase
        .from("contact_emails")
        .insert(added.map((email) => ({ email, contact_id: contactId }))),
    );
  }
  steps.push(() =>
    supabase.from("contact_emails").update({ is_primary: false }).eq("contact_id", contactId),
  );
  if (emails[0] !== undefined) {
    const first = emails[0];
    steps.push(() =>
      supabase
        .from("contact_emails")
        .update({ is_primary: true })
        .eq("email", first)
        .eq("contact_id", contactId)
        .select("email"),
    );
  }
  const removed = [...had].filter((email) => !keep.has(email));
  if (removed.length > 0) {
    steps.push(() =>
      supabase
        .from("contact_emails")
        .delete()
        .eq("contact_id", contactId)
        .in("email", removed)
        .select("email"),
    );
  }
  for (const step of steps) {
    const { data, error } = await step();
    if (error !== null) return error;
    if (Array.isArray(data) && data.length === 0) return { code: "42501" };
  }
  return null;
}

/** `details.reason` of a failure caused by an address someone else holds (D2). */
export const EMAIL_TAKEN = "email_taken";

export interface NewContactRow {
  /** An id made by the caller (Atlas's idempotent create); default the table's. */
  readonly id?: string;
  readonly name: string;
  readonly job_title: string | null;
  readonly phones: string[];
  readonly organization_id?: string | null;
  readonly notes_md?: string | null;
  readonly tags?: string[];
  /** migration 121 — 'atlas' from the Agent API; the table's default is 'owner'. */
  readonly created_by?: string;
}

export type InsertedContact =
  | { readonly ok: true; readonly id: string; readonly undo: (message: string) => Promise<Failure> }
  | Failure;

/**
 * A new person and their addresses (the first is the principal). Checks the addresses first,
 * naming whoever has one; if the addresses fail to insert, the person is deleted again, so a
 * failure leaves nothing half-made. `undo` lets the caller do the same after a later step.
 *
 * A failure caused by an address someone else holds (the check, or the primary key when
 * it was taken between the check and the insert) carries `details.reason = "email_taken"`, and a
 * caller-made `id` that already exists carries `details.reason = "id_exists"` (Atlas's replay).
 */
export async function insertContactWithEmails(
  supabase: Supabase,
  row: NewContactRow,
  emails: readonly string[],
): Promise<InsertedContact> {
  const taken = await emailsOwnedByOthers(supabase, emails, null);
  if (taken !== null) return fail("validation_failed", taken, { reason: EMAIL_TAKEN });

  const created = await supabase.from("contacts").insert(row).select("id").maybeSingle();
  if (created.error !== null) {
    return fail(
      "internal_error",
      dbErrorMessage(created.error),
      created.error.code === "23505" && row.id !== undefined ? { reason: "id_exists" } : undefined,
    );
  }
  if (created.data === null) return fail("internal_error", tr("Could not create the person."));
  const id = created.data.id;

  const undo = async (message: string, details?: unknown): Promise<Failure> => {
    await supabase.from("contacts").delete().eq("id", id);
    return fail("internal_error", message, details);
  };

  if (emails.length > 0) {
    const { error } = await supabase
      .from("contact_emails")
      .insert(emails.map((email, index) => ({ email, contact_id: id, is_primary: index === 0 })));
    if (error !== null) {
      return error.code === "23505"
        ? undo(tr("One of the emails now belongs to another person."), { reason: EMAIL_TAKEN })
        : undo(dbErrorMessage(error));
    }
  }
  return { ok: true, id, undo };
}
