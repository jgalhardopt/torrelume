/**
 * The import's store on the owner's session (`createClient()`, RLS admin only). Reads page
 * through every person and organisation, archived ones included: a re-run must see everyone the
 * first run created, past the 1000-row cap of one read.
 */
import "server-only";

import type { Supabase } from "./action-kit";
import type { ImportSnapshot, SnapshotContact, SnapshotOrganization } from "./import";
import type { ImportStore } from "./import-apply";

const PAGE = 1000;
/** A guard against a runaway loop, far above anything the owner keeps. */
const MAX_PAGES = 50;

/** A failure with the database's code only: its text never travels further. */
export class ImportStoreError extends Error {
  constructor(readonly code: string | null) {
    super("import store failure");
    this.name = "ImportStoreError";
  }
}

const check = (error: { code?: string } | null) => {
  if (error !== null) throw new ImportStoreError(error.code ?? null);
};

export function supabaseImportStore(supabase: Supabase): ImportStore {
  return {
    async readSnapshot(): Promise<ImportSnapshot> {
      const contacts: SnapshotContact[] = [];
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const { data, error } = await supabase
          .from("contacts")
          .select(
            "id, name, job_title, organization_id, notes_md, phones, tags, created_at, contact_emails(email)",
          )
          .order("id")
          .range(page * PAGE, page * PAGE + PAGE - 1);
        check(error);
        for (const row of data ?? []) {
          contacts.push({
            id: row.id,
            name: row.name,
            job_title: row.job_title,
            organization_id: row.organization_id,
            has_notes: row.notes_md !== null && row.notes_md.length > 0,
            phones: row.phones,
            tags: row.tags,
            emails: (row.contact_emails ?? []).map((e) => e.email),
            created_at: row.created_at,
          });
        }
        if ((data ?? []).length < PAGE) break;
      }
      const organizations: SnapshotOrganization[] = [];
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const { data, error } = await supabase
          .from("organizations")
          .select("id, name, organization_domains(domain)")
          .order("id")
          .range(page * PAGE, page * PAGE + PAGE - 1);
        check(error);
        for (const row of data ?? []) {
          organizations.push({
            id: row.id,
            name: row.name,
            domains: (row.organization_domains ?? []).map((d) => d.domain),
          });
        }
        if ((data ?? []).length < PAGE) break;
      }
      return { contacts, organizations };
    },

    async ensureOrganization(name: string): Promise<string> {
      const created = await supabase
        .from("organizations")
        .insert({ name, kind: "client" })
        .select("id")
        .maybeSingle();
      if (created.error === null && created.data !== null) return created.data.id;
      // 23505: the name index (`lower(btrim(name))`) says it exists: use that one.
      if (created.error?.code !== "23505") throw new ImportStoreError(created.error?.code ?? null);
      const found = await supabase
        .from("organizations")
        .select("id, name")
        .ilike(
          "name",
          name.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`),
        )
        .limit(1)
        .maybeSingle();
      check(found.error);
      if (found.data === null) throw new ImportStoreError(null);
      return found.data.id;
    },

    async insertContacts(rows) {
      const { error } = await supabase.from("contacts").insert(rows.map((row) => ({ ...row })));
      check(error);
    },

    async insertEmails(rows) {
      const { error } = await supabase
        .from("contact_emails")
        .insert(rows.map((row) => ({ ...row })));
      check(error);
    },

    async deleteContact(id) {
      const { error } = await supabase.from("contacts").delete().eq("id", id);
      check(error);
    },

    async updateContact(id, patch) {
      const { data, error } = await supabase
        .from("contacts")
        .update(patch)
        .eq("id", id)
        .select("id");
      check(error);
      if ((data ?? []).length === 0) throw new ImportStoreError("not_found");
    },
  };
}
