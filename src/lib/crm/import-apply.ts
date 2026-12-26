/**
 * ADR-0027 A4 — writing one batch of an import. The browser sends the rows the owner ticked
 * (never its plan); this reads what torrelume has now, plans again (`planImport`) and writes what that
 * plan says. Re-planning per batch is what keeps a re-run, a second tab or a later batch that
 * repeats an earlier one from creating anyone twice.
 *
 * Behind a small store so the rules can be tested against a stateful fake; the Supabase store is
 * `./import-store.ts`. A failure is counted, never thrown at the caller, and never carries
 * database text or contact data (the caller logs counts only).
 */
import { tr } from "@/i18n/crm";
import {
  collapseDuplicates,
  mergeTags,
  phoneKey,
  planImport,
  type ImportRow,
  type ImportSnapshot,
  type OrgTarget,
  type PlanOptions,
} from "./import";
import { EMAILS_MAX, PHONES_MAX } from "./schema";

export interface NewImportedContact {
  readonly id: string;
  readonly name: string;
  readonly job_title: string | null;
  readonly organization_id: string | null;
  readonly phones: string[];
  readonly notes_md: string | null;
  readonly tags: string[];
}

export interface ImportEmail {
  readonly email: string;
  readonly contact_id: string;
  readonly is_primary: boolean;
}

export interface ContactMergePatch {
  job_title?: string;
  organization_id?: string;
  notes_md?: string;
  phones?: string[];
  tags?: string[];
}

/** Each method throws on failure; `applyImport` decides what a failure costs. */
export interface ImportStore {
  readSnapshot(): Promise<ImportSnapshot>;
  /** The organisation's id: a new one, or the existing one when the name is taken (any case). */
  ensureOrganization(name: string): Promise<string>;
  insertContacts(rows: readonly NewImportedContact[]): Promise<void>;
  insertEmails(rows: readonly ImportEmail[]): Promise<void>;
  updateContact(id: string, patch: ContactMergePatch): Promise<void>;
  /** Undo a person just created whose addresses could not be stored. */
  deleteContact(id: string): Promise<void>;
}

export type SkipReason = "unchanged" | "conflict" | "failed";

export interface ImportOutcome {
  readonly created: number;
  readonly updated: number;
  readonly skipped: Readonly<Record<SkipReason, number>>;
  /** Addresses that could not be added to a person who was updated anyway. */
  readonly emailsNotSaved: number;
}

export const SKIP_LABEL: Readonly<Record<SkipReason, string>> = {
  unchanged: tr("nothing to add"),
  conflict: tr("another person's email"),
  failed: tr("error while saving"),
};

/** Write one batch. `newId` makes the contact ids here, so emails never depend on insert order. */
export async function applyImport(
  store: ImportStore,
  input: readonly ImportRow[],
  options: PlanOptions,
  newId: () => string = () => crypto.randomUUID(),
): Promise<ImportOutcome> {
  const skipped: Record<SkipReason, number> = { unchanged: 0, conflict: 0, failed: 0 };
  let created = 0;
  let updated = 0;
  let emailsNotSaved = 0;

  let snapshot: ImportSnapshot;
  try {
    snapshot = await store.readSnapshot();
  } catch {
    return { created, updated, skipped: { ...skipped, failed: input.length }, emailsNotSaved };
  }
  const { rows } = collapseDuplicates(input);
  // Rows folded into another one by the collapse are part of that row's write.
  const plan = planImport(rows, snapshot, options);

  // 1. Organisations: one per name, found again if it exists already.
  const orgIds = new Map<string, string | null>();
  const orgId = async (target: OrgTarget | null): Promise<string | null> => {
    if (target === null) return null;
    if (target.kind === "existing") return target.id;
    const key = target.name.toLowerCase();
    if (!orgIds.has(key)) {
      try {
        orgIds.set(key, await store.ensureOrganization(target.name));
      } catch {
        // The person is still worth having; without the organisation the owner can add it later.
        orgIds.set(key, null);
      }
    }
    return orgIds.get(key) ?? null;
  };

  // 2. New people, in one insert (one by one only if that fails, so one bad row costs one row).
  const creates: { contact: NewImportedContact; emails: string[] }[] = [];
  for (const item of plan.items) {
    if (item.action !== "create") continue;
    creates.push({
      contact: {
        id: newId(),
        name: item.row.name,
        job_title: item.add.job_title,
        organization_id: await orgId(item.add.organization),
        phones: [...item.add.phones],
        notes_md: item.add.notes,
        tags: [...item.add.tags],
      },
      emails: [...item.add.emails],
    });
  }
  let made = creates;
  if (creates.length > 0) {
    try {
      await store.insertContacts(creates.map((c) => c.contact));
    } catch {
      made = [];
      for (const entry of creates) {
        try {
          await store.insertContacts([entry.contact]);
          made.push(entry);
        } catch {
          skipped.failed += 1;
        }
      }
    }
  }
  const emailRows = made.flatMap(({ contact, emails }) =>
    emails.map((email, index) => ({ email, contact_id: contact.id, is_primary: index === 0 })),
  );
  if (emailRows.length > 0) {
    try {
      await store.insertEmails(emailRows);
    } catch {
      // Someone took an address between the read and the write. Person by person: one whose
      // addresses cannot be stored is removed again (as `insertContactWithEmails` does), so a
      // re-run finds no half-made person and creates them whole.
      const kept: typeof made = [];
      for (const entry of made) {
        if (entry.emails.length === 0) {
          kept.push(entry);
          continue;
        }
        try {
          await store.insertEmails(
            entry.emails.map((email, index) => ({
              email,
              contact_id: entry.contact.id,
              is_primary: index === 0,
            })),
          );
          kept.push(entry);
        } catch {
          await store.deleteContact(entry.contact.id).catch(() => undefined);
          skipped.failed += 1;
        }
      }
      made = kept;
    }
  }
  created += made.length;

  // 3. Matches: missing fields only. Two rows of one batch can match the same person (a shared
  // landline), so each merge is checked against the person as the previous merge left them.
  const current = new Map(snapshot.contacts.map((c) => [c.id, c]));
  for (const item of plan.items) {
    if (item.action === "unchanged") skipped.unchanged += 1;
    if (item.action === "conflict") skipped.conflict += 1;
    if (item.action !== "merge" || item.match === null) continue;
    const contact = current.get(item.match.id)!;
    const have = new Set(contact.phones.map(phoneKey));
    const phones = item.add.phones
      .filter((phone) => !have.has(phoneKey(phone)))
      .slice(0, Math.max(0, PHONES_MAX - contact.phones.length));
    const emails = item.add.emails
      .filter((email) => !contact.emails.includes(email))
      .slice(0, Math.max(0, EMAILS_MAX - contact.emails.length));
    const patch: ContactMergePatch = {};
    if (item.add.job_title !== null && contact.job_title === null) {
      patch.job_title = item.add.job_title;
    }
    if (item.add.notes !== null && !contact.has_notes) patch.notes_md = item.add.notes;
    if (phones.length > 0) patch.phones = [...contact.phones, ...phones];
    const tags = mergeTags(contact.tags, item.add.tags);
    if (tags.added.length > 0) patch.tags = tags.tags;
    if (contact.organization_id === null) {
      const org = await orgId(item.add.organization);
      if (org !== null) patch.organization_id = org;
    }
    if (Object.keys(patch).length === 0 && emails.length === 0) {
      skipped.unchanged += 1;
      continue;
    }
    try {
      if (Object.keys(patch).length > 0) await store.updateContact(contact.id, patch);
    } catch {
      skipped.failed += 1;
      continue;
    }
    let savedEmails: string[] = [];
    if (emails.length > 0) {
      try {
        await store.insertEmails(
          emails.map((email, index) => ({
            email,
            contact_id: contact.id,
            // The first address becomes the principal only for someone who had none.
            is_primary: contact.emails.length === 0 && index === 0,
          })),
        );
        savedEmails = emails;
      } catch {
        emailsNotSaved += emails.length;
        if (Object.keys(patch).length === 0) {
          skipped.failed += 1;
          continue;
        }
      }
    }
    current.set(contact.id, {
      ...contact,
      job_title: patch.job_title ?? contact.job_title,
      organization_id: patch.organization_id ?? contact.organization_id,
      has_notes: contact.has_notes || patch.notes_md !== undefined,
      phones: patch.phones ?? contact.phones,
      tags: patch.tags ?? contact.tags,
      emails: [...contact.emails, ...savedEmails],
    });
    updated += 1;
  }

  return { created, updated, skipped, emailsNotSaved };
}
