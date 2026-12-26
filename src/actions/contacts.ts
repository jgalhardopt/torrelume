"use server";

/**
 * ADR-0027 — `/contactos`: the list of people and organisations, a person's page and
 * an organisation's page. The project panel's actions stay in `./crm.ts` and are reused (a
 * person's edits go through `updateContact`, a call through `logInteraction`).
 *
 * The house shape: the admin gate, Zod over the input (`src/lib/crm/schema.ts`), the
 * cookie-backed client so RLS has its say, fixed pt-PT errors (`dbErrorMessage`, never the
 * database's text).
 *
 * Deleting follows ADR-0027 D6: a person's conversations stay (only the "who took part" links
 * go), and an organisation's people stay (their `organization_id` is set null by the table).
 */
import { langTag } from "@/i18n/config";
import { tr } from "@/i18n/crm";
import { uuidSchema } from "@/lib/contracts/common";
import {
  fail,
  insertContactWithEmails,
  invalid,
  UNAUTHORIZED,
  type Failure,
} from "@/lib/crm/action-kit";
import { CLOSED_TASK_STATUSES, DIRECTORY_LIMIT, lastContactByContact } from "@/lib/crm/directory";
import type { OrgKind } from "@/lib/crm/labels";
import {
  domainSchema,
  newContactSchema,
  organizationInputSchema,
  organizationPatchSchema,
  type NewContactInput,
  type OrganizationInput,
  type OrganizationPatchInput,
} from "@/lib/crm/schema";
import { dbErrorMessage } from "@/lib/db/error-message";
import type { TablesUpdate } from "@/lib/db/types";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";

import type { ConversationRow, CreateResult, PersonEmail } from "./crm";
import type { ActionResult } from "./projects";

/**
 * A person's timeline: the newest conversations, at most. Their ids travel in the URL of the
 * second read (`id=in.(…)`, 37 bytes each), so this also keeps that URL short.
 */
const TIMELINE_LIMIT = 100;

const ORG_NAME_TAKEN = tr("An organization with that name already exists.");

/* -------------------------------------------------------------------------- */
/* read shapes                                                                */
/* -------------------------------------------------------------------------- */

export interface OrgRef {
  readonly id: string;
  readonly name: string;
}

export interface DirectoryContact {
  readonly id: string;
  readonly name: string;
  readonly job_title: string | null;
  readonly organization: OrgRef | null;
  readonly phones: readonly string[];
  /** The principal first. */
  readonly emails: readonly PersonEmail[];
  readonly tags: readonly string[];
  readonly archived: boolean;
  /** The newest conversation with them, or null. */
  readonly last_contact_at: string | null;
  /** migration 121 — `owner`, or `atlas` when Atlas added them ("por Atlas"). */
  readonly created_by: string;
}

export interface DirectoryOrganization {
  readonly id: string;
  readonly name: string;
  readonly kind: OrgKind;
  readonly tax_id: string | null;
  readonly domains: readonly string[];
  readonly tags: readonly string[];
  readonly archived: boolean;
  /** How many of the people read belong to it. */
  readonly people: number;
}

export type DirectoryResult =
  | {
      readonly ok: true;
      readonly contacts: readonly DirectoryContact[];
      readonly organizations: readonly DirectoryOrganization[];
      /** True when the list stopped at `DIRECTORY_LIMIT`. */
      readonly truncated: boolean;
    }
  | Failure;

export interface ContactProject {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly role: string;
  readonly is_primary: boolean;
}

/** A conversation on a person's timeline: the project's row plus where it belongs. */
export interface ContactConversation extends ConversationRow {
  readonly project: OrgRef | null;
  /** The follow-up task's state: null without one, false once done, cancelled or deleted. */
  readonly follow_up_open: boolean | null;
}

export interface ContactDetail {
  readonly id: string;
  readonly name: string;
  readonly job_title: string | null;
  readonly organization: OrgRef | null;
  readonly phones: readonly string[];
  readonly emails: readonly PersonEmail[];
  readonly notes_md: string | null;
  readonly tags: readonly string[];
  readonly archived_at: string | null;
  readonly created_at: string;
  /** `owner`, or `atlas` when Atlas added them. */
  readonly created_by: string;
  readonly projects: readonly ContactProject[];
  /** Newest first. */
  readonly conversations: readonly ContactConversation[];
}

export type GetContactResult =
  | {
      readonly ok: true;
      readonly contact: ContactDetail;
      /** For the organisation picker: the active ones, plus theirs if it is archived. */
      readonly organizations: readonly OrgRef[];
    }
  | Failure;

export interface OrganizationPerson {
  readonly id: string;
  readonly name: string;
  readonly job_title: string | null;
  readonly phones: readonly string[];
  readonly email: string | null;
  readonly archived: boolean;
}

export interface OrganizationDetail {
  readonly id: string;
  readonly name: string;
  readonly kind: OrgKind;
  readonly tax_id: string | null;
  readonly website: string | null;
  readonly phone: string | null;
  readonly notes_md: string | null;
  readonly tags: readonly string[];
  readonly archived_at: string | null;
  readonly domains: readonly string[];
  readonly people: readonly OrganizationPerson[];
}

export type GetOrganizationResult =
  { readonly ok: true; readonly organization: OrganizationDetail } | Failure;

/* -------------------------------------------------------------------------- */
/* helpers                                                                    */
/* -------------------------------------------------------------------------- */

const sortEmails = (emails: readonly PersonEmail[]): PersonEmail[] =>
  [...emails].sort(
    (a, b) => Number(b.is_primary) - Number(a.is_primary) || a.email.localeCompare(b.email),
  );

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, langTag());

/** The organisation-name index refuses a second "Fennimoor" (any case): say so in words. */
const orgWriteError = (error: { code?: string; message?: string }): string =>
  error.code === "23505" ? ORG_NAME_TAKEN : dbErrorMessage(error);

/* -------------------------------------------------------------------------- */
/* the list                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Everyone and every organisation, archived included (the page filters), people by name. The
 * last contact comes from each person's conversation links, reduced here: PostgREST has no
 * aggregates turned on, and the embed is per person, so the row cap cannot cut it short.
 */
export async function listDirectory(): Promise<DirectoryResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const supabase = await createClient();

  const [people, orgs] = await Promise.all([
    supabase
      .from("contacts")
      .select(
        "id, name, job_title, phones, tags, archived_at, created_by, organizations(id, name), contact_emails(email, is_primary), interaction_contacts(interactions(occurred_at))",
      )
      .order("name")
      .limit(DIRECTORY_LIMIT),
    supabase
      .from("organizations")
      .select("id, name, kind, tax_id, tags, archived_at, organization_domains(domain)")
      .order("name"),
  ]);
  if (people.error !== null) return fail("internal_error", dbErrorMessage(people.error));
  if (orgs.error !== null) return fail("internal_error", dbErrorMessage(orgs.error));

  const rows = people.data ?? [];
  const last = lastContactByContact(
    rows.flatMap((row) =>
      (row.interaction_contacts ?? []).map((link) => ({
        contact_id: row.id,
        occurred_at: link.interactions?.occurred_at ?? null,
      })),
    ),
  );

  const headcount = new Map<string, number>();
  const contacts: DirectoryContact[] = rows.map((row) => {
    if (row.organizations !== null) {
      headcount.set(row.organizations.id, (headcount.get(row.organizations.id) ?? 0) + 1);
    }
    return {
      id: row.id,
      name: row.name,
      job_title: row.job_title,
      organization: row.organizations === null ? null : { ...row.organizations },
      phones: row.phones,
      emails: sortEmails(row.contact_emails ?? []),
      tags: row.tags,
      archived: row.archived_at !== null,
      last_contact_at: last.get(row.id) ?? null,
      created_by: row.created_by,
    };
  });
  contacts.sort(byName);

  const organizations: DirectoryOrganization[] = (orgs.data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind as OrgKind,
    tax_id: row.tax_id,
    domains: (row.organization_domains ?? []).map((d) => d.domain).sort(),
    tags: row.tags,
    archived: row.archived_at !== null,
    people: headcount.get(row.id) ?? 0,
  }));
  organizations.sort(byName);

  return { ok: true, contacts, organizations, truncated: rows.length >= DIRECTORY_LIMIT };
}

/* -------------------------------------------------------------------------- */
/* a person                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * One person: details, projects (with their role), the timeline (newest first) and the
 * organisations to pick from. The timeline is two reads: the ids of their conversations, then
 * those conversations with everyone who took part (filtering the participant embed itself would
 * leave only this person on each row).
 */
export async function getContact(id: string): Promise<GetContactResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("not_found", tr("Person not found."));
  const contactId = parsed.data;
  const supabase = await createClient();

  const [person, links, orgs] = await Promise.all([
    supabase
      .from("contacts")
      .select(
        "id, name, job_title, phones, notes_md, tags, archived_at, created_at, created_by, organizations(id, name), contact_emails(email, is_primary), project_contacts(role, is_primary, projects(id, name, status))",
      )
      .eq("id", contactId)
      .maybeSingle(),
    supabase
      .from("interaction_contacts")
      .select("interaction_id, interactions(occurred_at)")
      .eq("contact_id", contactId)
      .limit(5000),
    supabase.from("organizations").select("id, name").is("archived_at", null).order("name"),
  ]);
  if (person.error !== null) return fail("internal_error", dbErrorMessage(person.error));
  if (person.data === null) return fail("not_found", tr("Person not found."));
  if (links.error !== null) return fail("internal_error", dbErrorMessage(links.error));
  if (orgs.error !== null) return fail("internal_error", dbErrorMessage(orgs.error));

  // Newest first, then the first TIMELINE_LIMIT: the links carry no order of their own.
  const ids = (links.data ?? [])
    .map((row) => ({ id: row.interaction_id, at: row.interactions?.occurred_at ?? "" }))
    .sort((a, b) => Date.parse(b.at || "0") - Date.parse(a.at || "0"))
    .slice(0, TIMELINE_LIMIT)
    .map((row) => row.id);
  let conversations: ContactConversation[] = [];
  if (ids.length > 0) {
    const talks = await supabase
      .from("interactions")
      .select(
        "id, kind, direction, occurred_at, duration_min, outcome, subject, summary_md, ai_summary_md, next_step, next_step_due, follow_up_task_id, mail_from, source, created_by, projects(id, name), tasks(status, deleted_at), interaction_contacts(contacts(id, name)), interaction_transcripts(interaction_id)",
      )
      .in("id", ids)
      .order("occurred_at", { ascending: false });
    if (talks.error !== null) return fail("internal_error", dbErrorMessage(talks.error));
    conversations = (talks.data ?? []).map((row) => {
      const {
        interaction_contacts: who,
        projects: project,
        tasks: task,
        interaction_transcripts: kept,
        ...rest
      } = row;
      const people = (who ?? [])
        .map((link) => link.contacts)
        .filter((contact): contact is { id: string; name: string } => contact !== null)
        .sort(byName);
      return {
        ...(rest as Omit<ConversationRow, "people">),
        people,
        has_transcript: kept !== null && kept !== undefined,
        project: project === null ? null : { ...project },
        follow_up_open:
          task === null ? null : task.deleted_at === null && !CLOSED_TASK_STATUSES.has(task.status),
      };
    });
  }

  const row = person.data;
  const projects: ContactProject[] = (row.project_contacts ?? [])
    .filter((link) => link.projects !== null)
    .map((link) => ({
      id: link.projects!.id,
      name: link.projects!.name,
      status: link.projects!.status,
      role: link.role,
      is_primary: link.is_primary,
    }))
    .sort(byName);

  const organizations: OrgRef[] = [...(orgs.data ?? [])];
  if (row.organizations !== null && !organizations.some((o) => o.id === row.organizations!.id)) {
    organizations.push({ ...row.organizations });
    organizations.sort(byName);
  }

  return {
    ok: true,
    contact: {
      id: row.id,
      name: row.name,
      job_title: row.job_title,
      organization: row.organizations === null ? null : { ...row.organizations },
      phones: row.phones,
      emails: sortEmails(row.contact_emails ?? []),
      notes_md: row.notes_md,
      tags: row.tags,
      archived_at: row.archived_at,
      created_at: row.created_at,
      created_by: row.created_by,
      projects,
      conversations,
    },
    organizations,
  };
}

/** A new person without a project ("Nova pessoa" in `/contactos` or on an organisation's page). */
export async function createContact(input: NewContactInput): Promise<CreateResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = newContactSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error, tr("Invalid person."));
  const value = parsed.data;
  const supabase = await createClient();

  const created = await insertContactWithEmails(
    supabase,
    {
      name: value.name,
      job_title: value.job_title ?? null,
      phones: value.phones,
      organization_id: value.organization_id,
      notes_md: value.notes_md ?? null,
      tags: value.tags,
    },
    value.emails,
  );
  if (!created.ok) return created;
  return { ok: true, id: created.id };
}

/** Archive a person (out of the list and the pickers) or bring them back. Nothing is removed. */
export async function setContactArchived(id: string, archived: boolean): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success || typeof archived !== "boolean") {
    return fail("validation_failed", tr("Invalid person."));
  }
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("contacts")
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("id", parsed.data)
    .select("id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Person not found."));
  return { ok: true };
}

/**
 * Delete a person: their emails and project links go with them; their conversations stay on the
 * projects' timelines, without them (ADR-0027 D6).
 */
export async function deleteContact(id: string): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid person."));
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("contacts")
    .delete()
    .eq("id", parsed.data)
    .select("id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Person not found."));
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* an organisation                                                            */
/* -------------------------------------------------------------------------- */

export async function getOrganization(id: string): Promise<GetOrganizationResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("not_found", tr("Organization not found."));
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("organizations")
    .select(
      "id, name, kind, tax_id, website, phone, notes_md, tags, archived_at, organization_domains(domain), contacts(id, name, job_title, phones, archived_at, contact_emails(email, is_primary))",
    )
    .eq("id", parsed.data)
    .maybeSingle();
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if (data === null) return fail("not_found", tr("Organization not found."));

  const people: OrganizationPerson[] = (data.contacts ?? [])
    .map((person) => {
      const emails = sortEmails(person.contact_emails ?? []);
      return {
        id: person.id,
        name: person.name,
        job_title: person.job_title,
        phones: person.phones,
        email: emails[0]?.email ?? null,
        archived: person.archived_at !== null,
      };
    })
    .sort((a, b) => Number(a.archived) - Number(b.archived) || byName(a, b));

  return {
    ok: true,
    organization: {
      id: data.id,
      name: data.name,
      kind: data.kind as OrgKind,
      tax_id: data.tax_id,
      website: data.website,
      phone: data.phone,
      notes_md: data.notes_md,
      tags: data.tags,
      archived_at: data.archived_at,
      domains: (data.organization_domains ?? []).map((d) => d.domain).sort(),
      people,
    },
  };
}

export async function createOrganization(input: OrganizationInput): Promise<CreateResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = organizationInputSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error, tr("Invalid organization."));
  const value = parsed.data;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("organizations")
    .insert({
      name: value.name,
      kind: value.kind,
      tax_id: value.tax_id ?? null,
      website: value.website ?? null,
      phone: value.phone ?? null,
      notes_md: value.notes_md ?? null,
      tags: value.tags,
    })
    .select("id")
    .maybeSingle();
  if (error !== null) return fail("internal_error", orgWriteError(error));
  if (data === null) return fail("internal_error", tr("Could not create the organization."));
  return { ok: true, id: data.id };
}

export async function updateOrganization(
  id: string,
  patch: OrganizationPatchInput,
): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const idParsed = uuidSchema.safeParse(id);
  const parsed = organizationPatchSchema.safeParse(patch);
  if (!idParsed.success) return fail("validation_failed", tr("Invalid organization."));
  if (!parsed.success) return invalid(parsed.error, tr("Nothing to change."));

  // Only the fields sent: an absent one is left alone, a cleared one is null.
  const row = Object.fromEntries(
    Object.entries(parsed.data).filter(([, value]) => value !== undefined),
  ) as TablesUpdate<"organizations">;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("organizations")
    .update(row)
    .eq("id", idParsed.data)
    .select("id");
  if (error !== null) return fail("internal_error", orgWriteError(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Organization not found."));
  return { ok: true };
}

/**
 * Add an email domain to an organisation (D2): tidied, webmail refused, and refused naming the
 * owner when another organisation has it. Adding one it already has is a no-op.
 */
export async function addOrganizationDomain(
  organizationId: string,
  raw: string,
): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const idParsed = uuidSchema.safeParse(organizationId);
  if (!idParsed.success) return fail("validation_failed", tr("Invalid organization."));
  const parsed = domainSchema.safeParse(typeof raw === "string" ? raw : "");
  if (!parsed.success) return invalid(parsed.error, tr("Invalid domain."));
  const domain = parsed.data;
  const supabase = await createClient();

  const owner = await supabase
    .from("organization_domains")
    .select("domain, organization_id, organizations(name)")
    .eq("domain", domain)
    .maybeSingle();
  if (owner.error !== null) return fail("internal_error", dbErrorMessage(owner.error));
  if (owner.data !== null) {
    if (owner.data.organization_id === idParsed.data) return { ok: true };
    const name = owner.data.organizations?.name ?? tr("another organization");
    return fail(
      "validation_failed",
      tr("The domain {domain} already belongs to {name}.", { domain, name }),
    );
  }

  const { error } = await supabase
    .from("organization_domains")
    .insert({ domain, organization_id: idParsed.data });
  if (error !== null) {
    return fail(
      error.code === "23505" ? "validation_failed" : "internal_error",
      error.code === "23505"
        ? tr("The domain {domain} already belongs to another organization.", { domain })
        : dbErrorMessage(error),
    );
  }
  return { ok: true };
}

export async function removeOrganizationDomain(
  organizationId: string,
  domain: string,
): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const idParsed = uuidSchema.safeParse(organizationId);
  if (!idParsed.success || typeof domain !== "string" || domain.length === 0) {
    return fail("validation_failed", tr("Invalid domain."));
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("organization_domains")
    .delete()
    .eq("organization_id", idParsed.data)
    .eq("domain", domain.trim().toLowerCase());
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return { ok: true };
}

/** Archive an organisation or bring it back. Its people are left as they are. */
export async function setOrganizationArchived(
  id: string,
  archived: boolean,
): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success || typeof archived !== "boolean") {
    return fail("validation_failed", tr("Invalid organization."));
  }
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("organizations")
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("id", parsed.data)
    .select("id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Organization not found."));
  return { ok: true };
}

/** Delete an organisation and its domains. Its people stay, without an organisation (D6). */
export async function deleteOrganization(id: string): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid organization."));
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("organizations")
    .delete()
    .eq("id", parsed.data)
    .select("id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Organization not found."));
  return { ok: true };
}
