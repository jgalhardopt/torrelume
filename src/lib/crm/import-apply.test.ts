import { describe, expect, it } from "vitest";

import { parseContactsFile, snapshotCutoff, type ImportRow, type ImportSnapshot } from "./import";
import {
  applyImport,
  type ContactMergePatch,
  type ImportEmail,
  type ImportStore,
  type NewImportedContact,
} from "./import-apply";

/**
 * Writing an import against a stateful fake with the tables' own rules: an address
 * belongs to one person (primary key), one principal per person, one organisation per name (any
 * case). The rules that matter: create and merge, no address ever moves, a second run of the same
 * file creates and changes nothing.
 */

interface FakePerson extends NewImportedContact {
  phones: string[];
  tags: string[];
  created_at?: string;
}

class FakeStore implements ImportStore {
  people = new Map<string, FakePerson>();
  emails = new Map<string, { contact_id: string; is_primary: boolean }>();
  orgs = new Map<string, { id: string; name: string; domains: string[] }>();
  failEmailsOnce = false;
  failInsertFor: string | null = null;
  calls = { insertContacts: 0, updateContact: 0 };
  private seq = 0;

  async readSnapshot(): Promise<ImportSnapshot> {
    return {
      contacts: [...this.people.values()].map((p) => ({
        id: p.id,
        name: p.name,
        job_title: p.job_title,
        organization_id: p.organization_id,
        has_notes: p.notes_md !== null,
        phones: [...p.phones],
        tags: [...p.tags],
        emails: [...this.emails].filter(([, e]) => e.contact_id === p.id).map(([email]) => email),
        created_at: p.created_at ?? "2026-01-01T00:00:00.000Z",
      })),
      organizations: [...this.orgs.values()].map((o) => ({ ...o })),
    };
  }

  async ensureOrganization(name: string): Promise<string> {
    const found = [...this.orgs.values()].find(
      (o) => o.name.trim().toLowerCase() === name.trim().toLowerCase(),
    );
    if (found) return found.id;
    const id = `o${(this.seq += 1)}`;
    this.orgs.set(id, { id, name, domains: [] });
    return id;
  }

  /** The database clock: every insert statement is a second later than the one before. */
  private clock = Date.parse("2026-12-11T10:00:00.000Z");
  failEmailsFor: string | null = null;

  async insertContacts(rows: readonly NewImportedContact[]): Promise<void> {
    this.calls.insertContacts += 1;
    if (this.failInsertFor !== null && rows.some((r) => r.name === this.failInsertFor)) {
      throw new Error("check");
    }
    this.clock += 1000;
    const created_at = new Date(this.clock).toISOString();
    for (const row of rows) {
      this.people.set(row.id, { ...row, phones: [...row.phones], tags: [...row.tags], created_at });
    }
  }

  async deleteContact(id: string): Promise<void> {
    this.people.delete(id);
    for (const [email, e] of [...this.emails]) if (e.contact_id === id) this.emails.delete(email);
  }

  async insertEmails(rows: readonly ImportEmail[]): Promise<void> {
    if (this.failEmailsFor !== null && rows.some((r) => r.email === this.failEmailsFor)) {
      throw new Error("23505");
    }
    if (this.failEmailsOnce) {
      this.failEmailsOnce = false;
      throw new Error("23505");
    }
    // All or nothing, like one INSERT statement.
    const seen = new Set<string>();
    for (const row of rows) {
      if (this.emails.has(row.email) || seen.has(row.email)) throw new Error("23505");
      if (!this.people.has(row.contact_id)) throw new Error("23503");
      const primaries = [...this.emails.values()].filter(
        (e) => e.contact_id === row.contact_id && e.is_primary,
      ).length;
      if (row.is_primary && primaries > 0) throw new Error("23505 primary");
      seen.add(row.email);
    }
    for (const row of rows) {
      this.emails.set(row.email, { contact_id: row.contact_id, is_primary: row.is_primary });
    }
  }

  async updateContact(id: string, patch: ContactMergePatch): Promise<void> {
    this.calls.updateContact += 1;
    const person = this.people.get(id);
    if (!person) throw new Error("not_found");
    this.people.set(id, { ...person, ...patch } as FakePerson);
  }

  emailsOf(id: string): string[] {
    return [...this.emails].filter(([, e]) => e.contact_id === id).map(([email]) => email);
  }

  byName(name: string): FakePerson {
    const found = [...this.people.values()].find((p) => p.name === name);
    if (!found) throw new Error(`no ${name}`);
    return found;
  }
}

let ids = 0;
const newId = () => `p${(ids += 1)}`;

const VCF = [
  "BEGIN:VCARD",
  "VERSION:3.0",
  "FN:Tomas Vidal",
  "ORG:Fennimoor Ferries",
  "EMAIL;type=WORK:tomas@fennimoor.example",
  "EMAIL;type=HOME:tomas.c@webmail.example",
  "TEL;type=CELL:+351 912 345 678",
  "CATEGORIES:Clientes",
  "END:VCARD",
  "BEGIN:VCARD",
  "VERSION:3.0",
  "FN:Clara Nunes",
  "ORG:fennimoor ferries",
  "TEL:913 000 000",
  "END:VCARD",
  "BEGIN:VCARD",
  "VERSION:3.0",
  "FN:Maria Silva",
  "NOTE:Sem email nem telefone",
  "END:VCARD",
].join("\r\n");

const rowsOf = (text: string): ImportRow[] => {
  const parsed = parseContactsFile(text);
  if (!parsed.ok) throw new Error(parsed.message);
  return [...parsed.rows];
};

describe("applyImport", () => {
  it("creates people, their addresses (the first is the principal) and one organisation per name", async () => {
    const store = new FakeStore();
    const outcome = await applyImport(store, rowsOf(VCF), { keepTags: true }, newId);
    expect(outcome).toEqual({
      created: 3,
      updated: 0,
      skipped: { unchanged: 0, conflict: 0, failed: 0 },
      emailsNotSaved: 0,
    });
    expect(store.orgs.size).toBe(1);
    const tomas = store.byName("Tomas Vidal");
    expect(tomas).toMatchObject({ phones: ["+351 912 345 678"], tags: ["Clientes"] });
    expect(store.byName("Clara Nunes").organization_id).toBe(tomas.organization_id);
    expect(store.emails.get("tomas@fennimoor.example")).toEqual({
      contact_id: tomas.id,
      is_primary: true,
    });
    expect(store.emails.get("tomas.c@webmail.example")).toEqual({
      contact_id: tomas.id,
      is_primary: false,
    });
    // One insert for the whole batch.
    expect(store.calls.insertContacts).toBe(1);
  });

  it("creates nothing and changes nothing when the same file is imported again", async () => {
    const store = new FakeStore();
    await applyImport(store, rowsOf(VCF), { keepTags: true }, newId);
    const before = JSON.stringify([...store.people.values()]);
    const again = await applyImport(store, rowsOf(VCF), { keepTags: true }, newId);
    expect(again).toEqual({
      created: 0,
      updated: 0,
      skipped: { unchanged: 3, conflict: 0, failed: 0 },
      emailsNotSaved: 0,
    });
    expect(store.people.size).toBe(3);
    expect(store.calls.updateContact).toBe(0);
    expect(JSON.stringify([...store.people.values()])).toBe(before);
  });

  it("merges missing fields only and never moves an address from one person to another", async () => {
    const store = new FakeStore();
    store.people.set("clara", {
      id: "clara",
      name: "Clara Nunes",
      job_title: "Gerente",
      organization_id: null,
      phones: [],
      notes_md: "As notas do Alex",
      tags: [],
    });
    store.people.set("tomas", {
      id: "tomas",
      name: "Tomas",
      job_title: null,
      organization_id: null,
      phones: [],
      notes_md: null,
      tags: [],
    });
    store.emails.set("clara@nunes.example", { contact_id: "clara", is_primary: true });
    store.emails.set("tomas@fennimoor.example", { contact_id: "tomas", is_primary: true });

    const rows: ImportRow[] = [
      {
        key: "r1",
        name: "Clara M.",
        job_title: "Diretora",
        organization: null,
        emails: ["clara@nunes.example", "clara@pessoal.example"],
        phones: ["913 000 000"],
        notes: "Outra nota",
        tags: ["Fornecedores"],
        issues: [],
      },
      {
        key: "r2",
        name: "Misturado",
        job_title: null,
        organization: null,
        emails: ["clara@nunes.example", "tomas@fennimoor.example"],
        phones: [],
        notes: null,
        tags: [],
        issues: [],
      },
    ];
    // Two calls: in one file the shared address would fold the rows together first.
    const merged = await applyImport(store, [rows[0]!], { keepTags: true }, newId);
    expect(merged).toMatchObject({ created: 0, updated: 1 });
    const mixed = await applyImport(store, [rows[1]!], { keepTags: true }, newId);
    expect(mixed).toMatchObject({ created: 0, updated: 0, skipped: { conflict: 1 } });
    expect(store.people.get("clara")).toMatchObject({
      name: "Clara Nunes",
      job_title: "Gerente",
      notes_md: "As notas do Alex",
      phones: ["913 000 000"],
      tags: ["Fornecedores"],
    });
    expect(store.emailsOf("clara")).toEqual(["clara@nunes.example", "clara@pessoal.example"]);
    expect(store.emails.get("clara@pessoal.example")!.is_primary).toBe(false);
    expect(store.emailsOf("tomas")).toEqual(["tomas@fennimoor.example"]);
  });

  it("gives an address to someone who had none as their principal", async () => {
    const store = new FakeStore();
    store.people.set("maria", {
      id: "maria",
      name: "Maria",
      job_title: null,
      organization_id: null,
      phones: ["914 000 000"],
      notes_md: null,
      tags: [],
    });
    await applyImport(
      store,
      [
        {
          key: "r1",
          name: "Maria",
          job_title: null,
          organization: null,
          emails: ["maria@x.example"],
          phones: ["+351914000000"],
          notes: null,
          tags: [],
          issues: [],
        },
      ],
      { keepTags: false },
      newId,
    );
    expect(store.emails.get("maria@x.example")).toEqual({ contact_id: "maria", is_primary: true });
    expect(store.people.get("maria")!.phones).toEqual(["914 000 000"]);
  });

  it("merges two rows of one batch into the same person without adding the same phone twice", async () => {
    const store = new FakeStore();
    store.people.set("casa", {
      id: "casa",
      name: "Casa",
      job_title: null,
      organization_id: null,
      phones: ["281 000 000"],
      notes_md: null,
      tags: [],
    });
    const twin = (key: string): ImportRow => ({
      key,
      name: "Casa",
      job_title: null,
      organization: null,
      emails: [],
      phones: ["281 000 000", "917 777 777"],
      notes: null,
      tags: [],
      issues: [],
    });
    const outcome = await applyImport(store, [twin("r1"), twin("r2")], { keepTags: false }, newId);
    expect(outcome).toMatchObject({ updated: 1, skipped: { unchanged: 1 } });
    expect(store.people.get("casa")!.phones).toEqual(["281 000 000", "917 777 777"]);
  });

  it("does not merge a later batch's card into someone an earlier batch of the same run created (shared phone)", async () => {
    const store = new FakeStore();
    const snapshot = await store.readSnapshot();
    const cutoff = snapshotCutoff(snapshot);
    const card = (key: string, name: string, email: string): ImportRow => ({
      key,
      name,
      job_title: null,
      organization: null,
      emails: [email],
      phones: ["289 000 000"],
      notes: null,
      tags: [],
      issues: [],
    });
    // Two batches of one run, both carrying the preview's cutoff (nobody existed).
    await applyImport(
      store,
      [card("r1", "Clara Recepção", "clara@hotel.example")],
      { keepTags: false, matchCutoff: cutoff },
      newId,
    );
    const second = await applyImport(
      store,
      [card("r2", "Tomas Reservas", "tomas@hotel.example")],
      { keepTags: false, matchCutoff: cutoff },
      newId,
    );
    expect(second).toMatchObject({ created: 1, updated: 0 });
    expect(store.emailsOf(store.byName("Clara Recepção").id)).toEqual(["clara@hotel.example"]);
    expect(store.emailsOf(store.byName("Tomas Reservas").id)).toEqual(["tomas@hotel.example"]);

    // A new run (a new preview) sees both, by email: nothing to do.
    const again = await applyImport(
      store,
      [
        card("r1", "Clara Recepção", "clara@hotel.example"),
        card("r2", "Tomas Reservas", "tomas@hotel.example"),
      ],
      { keepTags: false, matchCutoff: snapshotCutoff(await store.readSnapshot()) },
      newId,
    );
    expect(again).toMatchObject({ created: 0, updated: 0, skipped: { unchanged: 2 } });
  });

  it("removes a new person again when their address cannot be stored, so a re-run makes them whole", async () => {
    const store = new FakeStore();
    store.failEmailsOnce = true;
    store.failEmailsFor = "tomas@fennimoor.example";
    const outcome = await applyImport(store, rowsOf(VCF), { keepTags: true }, newId);
    expect(outcome).toMatchObject({ created: 2, skipped: { failed: 1 } });
    expect([...store.people.values()].map((p) => p.name)).not.toContain("Tomas Vidal");
    store.failEmailsFor = null;
    const rerun = await applyImport(store, rowsOf(VCF), { keepTags: true }, newId);
    expect(rerun).toMatchObject({ created: 1, skipped: { unchanged: 2 } });
    expect(store.emailsOf(store.byName("Tomas Vidal").id)).toHaveLength(2);
  });

  it("counts a row that cannot be written and keeps the rest", async () => {
    const store = new FakeStore();
    store.failInsertFor = "Clara Nunes";
    const outcome = await applyImport(store, rowsOf(VCF), { keepTags: true }, newId);
    expect(outcome).toMatchObject({ created: 2, skipped: { failed: 1 } });
    expect(store.people.size).toBe(2);
  });

  it("keeps the person when an address was taken between the read and the write", async () => {
    const store = new FakeStore();
    store.failEmailsOnce = true;
    const outcome = await applyImport(store, rowsOf(VCF), { keepTags: true }, newId);
    expect(outcome).toMatchObject({ created: 3, emailsNotSaved: 0 });
    expect(store.emailsOf(store.byName("Tomas Vidal").id)).toHaveLength(2);
  });

  it("answers every row as failed when the read fails, writing nothing", async () => {
    const store = new FakeStore();
    store.readSnapshot = async () => {
      throw new Error("down");
    };
    const outcome = await applyImport(store, rowsOf(VCF), { keepTags: true }, newId);
    expect(outcome).toMatchObject({ created: 0, skipped: { failed: 3 } });
    expect(store.people.size).toBe(0);
  });
});
