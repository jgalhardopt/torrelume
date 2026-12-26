/**
 * Agent API — Atlas creates and edits people (ADR-0027 A5, docs/02 §4 addendum
 * "Contacts and conversations", note 17.7).
 *
 *   POST  /api/agent/contacts       contacts:write  → 201 { contact, created, replayed, organization_created }
 *                                                     200 on a replay of the same idempotency_key
 *   PATCH /api/agent/contacts/:id   contacts:write  → 200 { contact, changed, organization_created }
 *
 * Same plumbing as every `/api/agent/*` route (`runAgentRoute`: Bearer key, scope, 64 KB cap,
 * `last_used_at`, the error envelope). Only Atlas's global key can hold `contacts:write` (the
 * `api_keys` trigger, migrations 112 + 121), and only with `contacts:read`.
 *
 * What Atlas can never do here: delete, merge, archive or unarchive a person, touch tags, an
 * organisation's domains or a project link, or replace the owner's notes. Bodies are strict: any other
 * key (`notes_md`, `tags`, `archived_at`, `created_by`, `project`, …) is a 422.
 *
 * - **Who wrote it.** A new person is stored with `created_by = 'atlas'` (migration 121), shown as
 *   "por Atlas" in `/contactos`; an organisation created by name likewise. Every write leaves one
 *   `audit_log` row (`contact.create` / `contact.update`, actor `agent`, resource `contact:<id>`,
 *   field names only). If that row cannot be written the call answers 500 (the write stays; a retry
 *   replays or changes nothing, and writes the row).
 * - **Notes** (D5 has no Atlas column for people): Atlas's `notes` is **appended** to `notes_md` as
 *   its own paragraph, `Atlas, AAAA-MM-DD: …`; the owner's text is never replaced or cut. The same
 *   paragraph already at the end is not added twice (a retried PATCH).
 * - **One owner per address (D2).** A new person whose email someone already has is `409 conflict`
 *   `details.reason = "contact_exists"` with that person's id (archived included); an edit adding an
 *   address someone else owns is `409` `email_taken`. No override: nothing is ever moved.
 * - **Shared phones.** A phone (by digits) someone else already has, on a
 *   create or added on an edit, is `409` `phone_shared` with that person's id and name, unless the
 *   body says `allow_shared_phone: true` (the owner said yes to keeping both, e.g. a switchboard). The
 *   audit row then records that it was allowed and who already had the number.
 * - **Lists are changed, not replaced**: `add_emails` / `remove_emails`, `add_phones` /
 *   `remove_phones`. Atlas works from speech and never re-sends a whole list.
 *
 * Logs: the house line only (route, status, key name, error code). No name, phone, email or note.
 */
import { interpolate } from "@/i18n/core";
import { createHash, randomUUID } from "node:crypto";

import { z } from "zod";

import { ApiError } from "@/lib/auth/errors";
import { lisbonDayWindow } from "@/lib/calendar/briefing";
import { idempotencyKeySchema } from "@/lib/contracts/common";
import { phoneKey } from "@/lib/crm/import";
import {
  contactNameSchema,
  emailSchema,
  EMAILS_MAX,
  emailsSchema,
  JOB_TITLE_MAX,
  NOTES_MAX,
  orgNameSchema,
  PHONES_MAX,
  phonesSchema,
} from "@/lib/crm/schema";
import { log } from "@/lib/log";

import { CRM_NOTICE, type ContactJson } from "./crm";
import type {
  AgentCrmStore,
  CrmContactForWrite,
  CrmContactUpdate,
  CrmDuplicate,
  CrmOrganizationRef,
} from "./crm-store";
import { parseOrThrow, readBody, runAgentRoute, type AgentDeps, type AgentOutcome } from "./http";

/** One note Atlas adds (a sentence or two from a call), well under the column's 8000. */
export const ATLAS_NOTE_MAX = 2000;

/* -------------------------------------------------------------------------- */
/* Wire shapes                                                                */
/* -------------------------------------------------------------------------- */

export interface CreateContactResponse {
  notice: string;
  contact: ContactJson;
  created: boolean;
  /** True when the same `idempotency_key` already made this person (status 200). */
  replayed: boolean;
  organization_created: boolean;
}

export interface UpdateContactResponse {
  notice: string;
  contact: ContactJson;
  /** The fields that changed (`[]` when the edit was already there: a retry). */
  changed: string[];
  organization_created: boolean;
}

/* -------------------------------------------------------------------------- */
/* Validation (the `/contactos` field schemas, `src/lib/crm/schema.ts`)       */
/* -------------------------------------------------------------------------- */

const noteSchema = z.string().trim().min(1).max(ATLAS_NOTE_MAX);
const jobTitle = z.string().trim().min(1).max(JOB_TITLE_MAX);

const oneOrganization = (value: { organization_id?: unknown; organization_name?: unknown }) =>
  value.organization_id === undefined || value.organization_name === undefined;
const ORG_BOTH = {
  message: "Give organization_id or organization_name, not both",
  path: ["organization_name"],
};

export const createContactSchema = z
  .object({
    name: contactNameSchema,
    job_title: jobTitle.optional(),
    /** An existing organisation (the id a contact read gave). */
    organization_id: z.uuid().optional(),
    /** Matched by name (accents, case, punctuation ignored), else created (`kind` client). */
    organization_name: orgNameSchema.optional(),
    emails: emailsSchema.default([]),
    phones: phonesSchema.default([]),
    notes: noteSchema.optional(),
    idempotency_key: idempotencyKeySchema.optional(),
    /** The owner said yes to keeping two people with the same phone (a switchboard, a couple). */
    allow_shared_phone: z.boolean().optional(),
  })
  // `.strict()` keeps Atlas out of what is the owner's: `notes_md`, `tags`, `archived_at`, `created_by`,
  // a project link (or any other key) is a 422, never silently dropped.
  .strict()
  .refine(oneOrganization, ORG_BOTH);
export type CreateContactRequest = z.infer<typeof createContactSchema>;

export const updateContactSchema = z
  .object({
    name: contactNameSchema.optional(),
    /** null clears it. */
    job_title: jobTitle.nullable().optional(),
    /** null takes the person out of their organisation (the organisation stays). */
    organization_id: z.uuid().nullable().optional(),
    organization_name: orgNameSchema.optional(),
    add_emails: emailsSchema.optional(),
    remove_emails: z.array(emailSchema).max(EMAILS_MAX).optional(),
    add_phones: phonesSchema.optional(),
    remove_phones: z.array(z.string().trim().min(1).max(40)).max(PHONES_MAX).optional(),
    notes: noteSchema.optional(),
    allow_shared_phone: z.boolean().optional(),
  })
  .strict()
  .refine(oneOrganization, ORG_BOTH)
  .refine(
    ({ allow_shared_phone: _flag, ...fields }) =>
      Object.values(fields).some((field) => field !== undefined),
    { message: "Nothing to change" },
  );
export type UpdateContactRequest = z.infer<typeof updateContactSchema>;

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * A uuid (RFC 9562 version 8) from the key and Atlas's idempotency key: same pair, same person.
 * The MCP calendar's `idempotentEventId` pattern: a retry hits the primary key, no extra column.
 */
export function idempotentContactId(apiKeyId: string, idempotencyKey: string): string {
  const hex = createHash("sha256")
    .update(`torrelume-contact:${apiKeyId}:${idempotencyKey}`, "utf8")
    .digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Atlas's paragraph in `notes_md`: dated (the owner's day), so the owner sees who wrote it and when. */
export function atlasNote(text: string, now: Date): string {
  return `Atlas, ${lisbonDayWindow(now).date}: ${text.trim()}`;
}

/** The owner's notes plus Atlas's paragraph; null when it would pass the column's 8000. */
export function appendNote(existing: string | null, paragraph: string): string | null {
  const before = existing?.trimEnd() ?? "";
  if (before.endsWith(paragraph)) return before;
  const next = before.length === 0 ? paragraph : `${before}\n\n${paragraph}`;
  return next.length > NOTES_MAX ? null : next;
}

function requireStore(deps: AgentDeps): AgentCrmStore {
  if (!deps.crm) throw ApiError.notImplemented("Contacts are not wired on this server");
  return deps.crm;
}

/** Store failures become a fixed 500: database text never reaches Atlas or the log. */
async function stored<T>(route: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    log("error", "agent.crm.store_error", {
      route,
      code: (error as { code?: string } | null)?.code ?? null,
    });
    throw ApiError.internal("Internal error");
  }
}

async function jsonBody(request: Request): Promise<unknown> {
  const raw = await readBody(request);
  try {
    return JSON.parse(raw);
  } catch {
    throw ApiError.invalidRequest("Body is not valid JSON");
  }
}

const tooMany = (field: string, max: number) =>
  ApiError.validationFailed({ fieldErrors: { [field]: [`At most ${max} in all`] } });

/** The organisation the body names: by id (must exist), or by name (matched, else created). */
async function resolveOrganization(
  route: string,
  store: AgentCrmStore,
  body: { organization_id?: string | null; organization_name?: string },
): Promise<{ id: string | null; created: boolean } | undefined> {
  if (body.organization_name !== undefined) {
    const name = body.organization_name;
    const known = await stored(route, () => store.findOrganizationByName(name));
    if (known !== null) return { id: known.id, created: false };
    const made = await stored(route, () => store.createOrganization(name));
    return { id: made.id, created: made.created };
  }
  if (body.organization_id === undefined) return undefined;
  if (body.organization_id === null) return { id: null, created: false };
  const id = body.organization_id;
  const org: CrmOrganizationRef | null = await stored(route, () => store.findOrganization(id));
  if (org === null) throw ApiError.notFound(`No organization '${id}'`);
  return { id: org.id, created: false };
}

async function contactJson(route: string, store: AgentCrmStore, id: string): Promise<ContactJson> {
  const contact = await stored(route, () => store.getContact(id));
  if (contact === null) throw ApiError.internal("Internal error");
  return contact;
}

function contactExists(duplicate: CrmDuplicate) {
  return ApiError.conflict(interpolate("Someone with this email is already in {app}"), {
    reason: "contact_exists",
    contact_id: duplicate.contact_id,
    match: duplicate.match,
    archived: duplicate.archived,
  });
}

/** Someone else already has the phone: Atlas names them and asks the owner before keeping both. */
function phoneShared(duplicate: CrmDuplicate) {
  return ApiError.conflict(
    interpolate(
      "Another person in {app} has this phone; send allow_shared_phone after {owner} agrees",
    ),
    {
      reason: "phone_shared",
      contact_id: duplicate.contact_id,
      name: duplicate.name,
      archived: duplicate.archived,
    },
  );
}

/** The other people who already have one of these phones (by digits), `self` left out. */
async function phoneOwners(
  route: string,
  store: AgentCrmStore,
  phones: readonly string[],
  self: string | null,
): Promise<CrmDuplicate[]> {
  if (phones.length === 0) return [];
  const found = await stored(route, () => store.findDuplicates([], phones.map(phoneKey)));
  const seen = new Set<string>();
  return found.filter((d) => {
    if (d.match !== "phone" || d.contact_id === self || seen.has(d.contact_id)) return false;
    seen.add(d.contact_id);
    return true;
  });
}

/** Audit metadata when the owner allowed a shared phone: that it was allowed, and who had it (ids). */
function sharedPhoneAudit(sharedWith: readonly CrmDuplicate[]): Record<string, unknown> {
  return sharedWith.length === 0
    ? {}
    : { shared_phone_allowed: true, shared_phone_with: sharedWith.map((d) => d.contact_id) };
}

/* -------------------------------------------------------------------------- */
/* POST /api/agent/contacts                                                   */
/* -------------------------------------------------------------------------- */

export function handleCreateContact(
  deps: AgentDeps,
  request: Request,
): Promise<AgentOutcome<CreateContactResponse>> {
  const route = "agent.contacts.create";
  return runAgentRoute<CreateContactResponse>(
    deps,
    request,
    { route, scope: "contacts:write" },
    async (key) => {
      const body = parseOrThrow(createContactSchema, await jsonBody(request));
      const store = requireStore(deps);
      const id =
        body.idempotency_key === undefined
          ? randomUUID()
          : idempotentContactId(key.id, body.idempotency_key);

      /** A retry of the same key: the person it made, or 409 when the key named someone else. */
      const replay = async (): Promise<{ status: number; body: CreateContactResponse } | null> => {
        if (body.idempotency_key === undefined) return null;
        const earlier: CrmContactForWrite | null = await stored(route, () =>
          store.contactForWrite(id),
        );
        if (earlier === null) return null;
        if (earlier.created_by !== "atlas" || earlier.name !== body.name) {
          throw ApiError.conflict(
            `idempotency_key '${body.idempotency_key}' was used for another person`,
            { reason: "idempotency_conflict", contact_id: earlier.id },
          );
        }
        await stored(route, () =>
          store.audit({
            action: "contact.create",
            agent_id: key.agentId,
            contact_id: id,
            metadata: { via: "agent_api", replayed: true },
          }),
        );
        return {
          status: 200,
          body: {
            notice: CRM_NOTICE,
            contact: await contactJson(route, store, id),
            created: false,
            replayed: true,
            organization_created: false,
          },
        };
      };

      // The replay check comes before the duplicate guard: otherwise a retry would meet the
      // person its first call made and answer contact_exists.
      const first = await replay();
      if (first !== null) return first;

      // An email someone has: always refused (D2, no override). A phone: refused unless the owner
      // agreed to keep both (allow_shared_phone).
      const byEmail = await stored(route, () => store.findDuplicates(body.emails, []));
      const emailOwner = byEmail.find((d) => d.match === "email");
      if (emailOwner !== undefined) throw contactExists(emailOwner);
      const sharedWith = await phoneOwners(route, store, body.phones, null);
      if (sharedWith[0] !== undefined && body.allow_shared_phone !== true) {
        throw phoneShared(sharedWith[0]);
      }

      const org = await resolveOrganization(route, store, body);
      const now = deps.now();
      const written = await stored(route, () =>
        store.insertContact(
          {
            id,
            name: body.name,
            job_title: body.job_title ?? null,
            organization_id: org?.id ?? null,
            phones: body.phones,
            notes_md: body.notes === undefined ? null : atlasNote(body.notes, now),
            // Fixed, never taken from the body: only Atlas's key reaches this route.
            created_by: "atlas",
          },
          body.emails,
        ),
      );
      if (!written.ok) {
        if (written.reason === "id_exists") {
          // Two calls with the same key at once: the other one made it.
          const again = await replay();
          if (again !== null) return again;
        }
        if (written.reason === "email_taken") {
          // An address was taken between the check and the write (the primary key, D2): the new
          // person was removed again; answer with whoever has it now.
          const now2 = await stored(route, () => store.findDuplicates(body.emails, []));
          if (now2[0] !== undefined) throw contactExists(now2[0]);
        }
        throw ApiError.internal("Internal error");
      }

      const fields = [
        "name",
        ...(body.job_title !== undefined ? ["job_title"] : []),
        ...(org !== undefined ? ["organization"] : []),
        ...(body.emails.length > 0 ? ["emails"] : []),
        ...(body.phones.length > 0 ? ["phones"] : []),
        ...(body.notes !== undefined ? ["notes"] : []),
      ];
      await stored(route, () =>
        store.audit({
          action: "contact.create",
          agent_id: key.agentId,
          contact_id: id,
          metadata: {
            via: "agent_api",
            fields,
            organization_id: org?.id ?? null,
            organization_created: org?.created ?? false,
            idempotent: body.idempotency_key !== undefined,
            ...sharedPhoneAudit(sharedWith),
          },
        }),
      );
      return {
        status: 201,
        body: {
          notice: CRM_NOTICE,
          contact: await contactJson(route, store, id),
          created: true,
          replayed: false,
          organization_created: org?.created ?? false,
        },
      };
    },
  );
}

/* -------------------------------------------------------------------------- */
/* PATCH /api/agent/contacts/:id                                              */
/* -------------------------------------------------------------------------- */

/**
 * Idempotent by nature, like the calendar's update: the same body twice changes nothing the
 * second time (an address already added, a phone already gone, a note already at the end).
 */
export function handleUpdateContact(
  deps: AgentDeps,
  request: Request,
  rawId: string,
): Promise<AgentOutcome<UpdateContactResponse>> {
  const route = "agent.contacts.update";
  return runAgentRoute<UpdateContactResponse>(
    deps,
    request,
    { route, scope: "contacts:write" },
    async (key) => {
      const id = parseOrThrow(z.uuid(), rawId);
      const body = parseOrThrow(updateContactSchema, await jsonBody(request));
      const store = requireStore(deps);

      const current = await stored(route, () => store.contactForWrite(id));
      if (current === null) throw ApiError.notFound(`No contact '${id}'`);
      if (current.archived) {
        // Archived is the owner's "put away" (A1): Atlas neither edits nor brings people back.
        throw ApiError.conflict(
          interpolate("The contact is archived; {owner} brings them back in /contactos"),
          {
            reason: "contact_archived",
            contact_id: id,
          },
        );
      }

      const patch: { -readonly [K in keyof CrmContactUpdate]: CrmContactUpdate[K] } = {};
      const changed: string[] = [];
      let sharedWith: CrmDuplicate[] = [];

      if (body.name !== undefined && body.name !== current.name) {
        patch.name = body.name;
        changed.push("name");
      }
      if (body.job_title !== undefined && body.job_title !== current.job_title) {
        patch.job_title = body.job_title;
        changed.push("job_title");
      }

      // Emails: the current list (principal first) minus the removed, plus the added.
      if (body.add_emails !== undefined || body.remove_emails !== undefined) {
        const remove = new Set(body.remove_emails ?? []);
        const kept = current.emails.filter((email) => !remove.has(email));
        const added = (body.add_emails ?? []).filter((email) => !kept.includes(email));
        const next = [...kept, ...added];
        if (next.length > EMAILS_MAX) throw tooMany("add_emails", EMAILS_MAX);
        if (added.length > 0) {
          const owners = await stored(route, () => store.emailOwners(added));
          const other = owners.find((owner) => owner.contact_id !== id);
          if (other !== undefined) {
            throw ApiError.conflict(interpolate("That email belongs to another person in {app}"), {
              reason: "email_taken",
              contact_id: other.contact_id,
            });
          }
        }
        if (next.join("\n") !== current.emails.join("\n")) {
          patch.emails = next;
          changed.push("emails");
        }
      }

      // Phones: compared by digits (the import's `phoneKey`), so "+351 912…" removes "912…".
      if (body.add_phones !== undefined || body.remove_phones !== undefined) {
        const remove = new Set((body.remove_phones ?? []).map(phoneKey));
        const kept = current.phones.filter((phone) => !remove.has(phoneKey(phone)));
        const keys = new Set(kept.map(phoneKey));
        const added: string[] = [];
        for (const phone of body.add_phones ?? []) {
          if (keys.has(phoneKey(phone))) continue;
          keys.add(phoneKey(phone));
          added.push(phone);
        }
        const next = [...kept, ...added];
        if (next.length > PHONES_MAX) throw tooMany("add_phones", PHONES_MAX);
        sharedWith = await phoneOwners(route, store, added, id);
        if (sharedWith[0] !== undefined && body.allow_shared_phone !== true) {
          throw phoneShared(sharedWith[0]);
        }
        if (next.join("\n") !== current.phones.join("\n")) {
          patch.phones = next;
          changed.push("phones");
        }
      }

      if (body.notes !== undefined) {
        const next = appendNote(current.notes_md, atlasNote(body.notes, deps.now()));
        if (next === null) {
          throw ApiError.conflict(
            interpolate("The notes are full; {owner} can tidy them in /contactos"),
            {
              reason: "notes_full",
              contact_id: id,
            },
          );
        }
        if (next !== (current.notes_md ?? "")) {
          patch.notes_md = next;
          changed.push("notes");
        }
      }

      // Last, so a refusal above never leaves a new organisation behind.
      const org = await resolveOrganization(route, store, body);
      if (org !== undefined && org.id !== current.organization_id) {
        patch.organization_id = org.id;
        changed.push("organization");
      }

      if (changed.length > 0) {
        const written = await stored(route, () => store.updateContact(id, patch));
        if (!written.ok) {
          if (written.reason === "not_found") throw ApiError.notFound(`No contact '${id}'`);
          if (written.reason === "email_taken") {
            const owners = await stored(route, () => store.emailOwners(patch.emails ?? []));
            const other = owners.find((owner) => owner.contact_id !== id);
            throw ApiError.conflict(interpolate("That email belongs to another person in {app}"), {
              reason: "email_taken",
              contact_id: other?.contact_id ?? null,
            });
          }
          throw ApiError.internal("Internal error");
        }
      }

      await stored(route, () =>
        store.audit({
          action: "contact.update",
          agent_id: key.agentId,
          contact_id: id,
          metadata: {
            via: "agent_api",
            fields: changed,
            organization_id: changed.includes("organization") ? (org?.id ?? null) : undefined,
            organization_created: org?.created ?? false,
            ...sharedPhoneAudit(sharedWith),
          },
        }),
      );
      return {
        status: 200,
        body: {
          notice: CRM_NOTICE,
          contact: await contactJson(route, store, id),
          changed,
          organization_created: org?.created ?? false,
        },
      };
    },
  );
}
