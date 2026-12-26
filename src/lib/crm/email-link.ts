import "server-only";

/**
 * ADR-0027 D2, D4, A1 — an email linked to a project, written the same way by
 * "Associar a projeto" (the admin's cookie client, RLS) and by the rule action "ligar ao projeto"
 * (the rules engine's service client). Headers only: the Message-ID (the key), sender, subject,
 * date, and where it was (account, folder, UID) as a hint for opening it. Never the body.
 *
 * The suggestion answers "which project is this about?" from the people of ADR-0027: an exact
 * address (`contact_emails`) gives that person's projects; otherwise the domain
 * (`organization_domains`) gives the projects of the organisation's people. For the owner's own mail the
 * recipients are asked instead of the sender (ADR-0027 A2).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/db/types";

import { domainOf, fitText, rankSuggestions, type ProjectSuggestion } from "./links";
import { WEBMAIL_DOMAINS } from "./normalise";

type Db = SupabaseClient<Database>;

const SUGGESTIONS_MAX = 5;
const PG_UNIQUE = "23505";

/** Every address the owner sends from (the mail accounts), lowercased. */
export async function ownAddresses(db: Db): Promise<Set<string>> {
  const { data, error } = await db.from("mail_accounts").select("email");
  if (error !== null) throw new Error("mail accounts: read failed");
  return new Set((data ?? []).map((row) => row.email.trim().toLowerCase()));
}

export interface MatchedContact {
  readonly id: string;
  readonly name: string;
  readonly organization_id: string | null;
}

/** The people whose address is one of `addresses` (exact, lowercased; D2: one owner each). */
export async function matchContacts(
  db: Db,
  addresses: readonly string[],
): Promise<MatchedContact[]> {
  if (addresses.length === 0) return [];
  const { data, error } = await db
    .from("contact_emails")
    .select("contacts(id, name, organization_id)")
    .in("email", [...addresses]);
  if (error !== null) throw new Error("contact emails: read failed");
  const byId = new Map<string, MatchedContact>();
  for (const row of data ?? []) if (row.contacts !== null) byId.set(row.contacts.id, row.contacts);
  return [...byId.values()];
}

type Reason = ProjectSuggestion["reason"];

/** The live projects of some people, as suggestions. */
async function projectsOf(
  db: Db,
  contactIds: readonly string[],
  reason: Reason,
  via: (contactId: string) => string,
): Promise<ProjectSuggestion[]> {
  if (contactIds.length === 0) return [];
  const { data, error } = await db
    .from("project_contacts")
    .select("contact_id, is_primary, projects(id, name, status, updated_at)")
    .in("contact_id", [...contactIds]);
  if (error !== null) throw new Error("project contacts: read failed");
  return (data ?? []).flatMap((row) =>
    row.projects === null || row.projects.status === "archived"
      ? []
      : [
          {
            id: row.projects.id,
            name: row.projects.name,
            reason,
            via: via(row.contact_id),
            primary: row.is_primary,
            updated_at: row.projects.updated_at,
          },
        ],
  );
}

export interface SenderSuggestion {
  /** People found by exact address: they go on the interaction as its people. */
  readonly contacts: readonly MatchedContact[];
  /** Projects to offer first, best first (at most 5). */
  readonly projects: readonly ProjectSuggestion[];
}

/**
 * Projects for an email whose counterpart addresses are `addresses` (`counterpartAddresses`):
 * the people's own projects; when they have none, their organisations' (by the people found, and
 * by the addresses' domains; webmail domains identify nobody).
 */
export async function suggestProjects(
  db: Db,
  addresses: readonly string[],
): Promise<SenderSuggestion> {
  const contacts = await matchContacts(db, addresses);
  const names = new Map(contacts.map((c) => [c.id, c.name]));
  const own = await projectsOf(
    db,
    contacts.map((c) => c.id),
    "contact",
    (id) => names.get(id) ?? "",
  );
  if (own.length > 0) {
    return { contacts, projects: rankSuggestions(own).slice(0, SUGGESTIONS_MAX) };
  }

  const domains = [
    ...new Set(
      addresses.map(domainOf).filter((d): d is string => d !== null && !WEBMAIL_DOMAINS.has(d)),
    ),
  ];
  const orgNames = new Map<string, string>();
  if (domains.length > 0) {
    const { data, error } = await db
      .from("organization_domains")
      .select("organization_id, organizations(name)")
      .in("domain", domains);
    if (error !== null) throw new Error("organization domains: read failed");
    for (const row of data ?? []) orgNames.set(row.organization_id, row.organizations?.name ?? "");
  }
  for (const c of contacts) if (c.organization_id !== null) orgNames.set(c.organization_id, "");
  if (orgNames.size === 0) return { contacts, projects: [] };

  const { data: people, error } = await db
    .from("contacts")
    .select("id, organization_id, organizations(name)")
    .in("organization_id", [...orgNames.keys()])
    .is("archived_at", null);
  if (error !== null) throw new Error("contacts: read failed");
  const orgOf = new Map(
    (people ?? []).map((p) => [
      p.id,
      p.organizations?.name || orgNames.get(p.organization_id ?? "") || "",
    ]),
  );
  const viaOrg = await projectsOf(
    db,
    [...orgOf.keys()],
    "organization",
    (id) => orgOf.get(id) ?? "",
  );
  return { contacts, projects: rankSuggestions(viaOrg).slice(0, SUGGESTIONS_MAX) };
}

export interface EmailLinkInput {
  readonly projectId: string;
  readonly accountId: string | null;
  /** Already in the stored shape (`normaliseMessageId`). */
  readonly messageId: string;
  readonly mailbox: string;
  readonly uid: number;
  readonly from: string | null;
  readonly subject: string | null;
  readonly date: string | null;
  readonly direction: "in" | "out";
  readonly contactIds: readonly string[];
  /** `owner` from the UI, `mail-rules` from a rule. */
  readonly createdBy: string;
}

export type EmailLinkResult =
  | { readonly ok: true; readonly id: string; readonly created: boolean }
  | { readonly ok: false; readonly error: { code?: string; message?: string } };

/**
 * Write the `email` interaction and its people. The same email on the same project is one row
 * (`interactions_mail_once_per_project`): a second link answers with the existing row
 * (`created: false`). It is a partial index, which PostgREST's upsert cannot name, so this is an
 * insert that treats 23505 as "already linked". If the people cannot be written, the new row is
 * removed again (as `logInteraction` does).
 */
export async function writeEmailLink(db: Db, input: EmailLinkInput): Promise<EmailLinkResult> {
  const inserted = await db
    .from("interactions")
    .insert({
      kind: "email",
      direction: input.direction,
      occurred_at: input.date ?? new Date().toISOString(),
      subject: fitText(input.subject, 200),
      project_id: input.projectId,
      mail_account_id: input.accountId,
      mail_message_id: input.messageId,
      // A hint only (the Message-ID is the key); a path longer than the column is not kept.
      mail_mailbox: input.mailbox.length <= 200 ? input.mailbox : null,
      mail_uid: input.uid > 0 ? input.uid : null,
      mail_from: fitText(input.from, 320),
      source: "mail",
      created_by: input.createdBy,
    })
    .select("id")
    .maybeSingle();

  if (inserted.error !== null) {
    if (inserted.error.code !== PG_UNIQUE) return { ok: false, error: inserted.error };
    const existing = await db
      .from("interactions")
      .select("id")
      .eq("project_id", input.projectId)
      .eq("mail_message_id", input.messageId)
      .maybeSingle();
    if (existing.error !== null || existing.data === null) {
      return { ok: false, error: existing.error ?? { message: "not found" } };
    }
    return { ok: true, id: existing.data.id, created: false };
  }
  if (inserted.data === null) return { ok: false, error: { message: "no row" } };
  const id = inserted.data.id;

  if (input.contactIds.length > 0) {
    const { error } = await db.from("interaction_contacts").upsert(
      [...new Set(input.contactIds)].map((contact_id) => ({ interaction_id: id, contact_id })),
      { onConflict: "interaction_id,contact_id", ignoreDuplicates: true },
    );
    if (error !== null) {
      await db.from("interactions").delete().eq("id", id);
      return { ok: false, error };
    }
  }
  return { ok: true, id, created: true };
}
