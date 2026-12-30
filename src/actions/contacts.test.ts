import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `src/actions/contacts.ts`, and `updateContact`'s new fields in `./crm.ts`. The
 * chainable `from(...)` stand-in of `./crm.test.ts`, one `Op` per statement.
 */
const getAdminUser = vi.fn();
const createClient = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson: getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/actions/tasks", () => ({ createTask: vi.fn() }));

const contacts = await import("./contacts");
const { updateContact } = await import("./crm");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const TOMAS = "22222222-2222-4222-8222-222222222222";
const CLARA = "33333333-3333-4333-8333-333333333333";
const FENNIMOOR = "44444444-4444-4444-8444-444444444444";
const OTHER = "55555555-5555-4555-8555-555555555555";
const PROJECT = "66666666-6666-4666-8666-666666666666";

type Result = { data: unknown; error: { code?: string; message: string } | null };
type Op = {
  table: string;
  select?: string;
  update?: unknown;
  insert?: unknown;
  delete?: true;
  eq?: [string, unknown][];
  in?: [string, unknown][];
};

function mockSupabase(results: Result[]) {
  const queue = [...results];
  const ops: Op[] = [];
  let current: Op = { table: "" };
  const next = (): Result => queue.shift() ?? { data: null, error: null };

  const builder: Record<string, unknown> = {
    update: (values: unknown) => ((current.update = values), builder),
    insert: (values: unknown) => ((current.insert = values), builder),
    delete: () => ((current.delete = true), builder),
    select: (columns?: string) => {
      if (columns !== undefined && current.select === undefined) current.select = columns;
      return builder;
    },
    eq: (column: string, value: unknown) => ((current.eq ??= []).push([column, value]), builder),
    in: (column: string, value: unknown) => ((current.in ??= []).push([column, value]), builder),
    is: () => builder,
    order: () => builder,
    limit: () => builder,
    maybeSingle: () => Promise.resolve(next()),
    then: (resolve: (value: Result) => unknown) => Promise.resolve(next()).then(resolve),
  };
  const from = vi.fn((table: string) => {
    current = { table };
    ops.push(current);
    return builder;
  });
  createClient.mockResolvedValue({ from });
  return ops;
}

const ok = (data: unknown = null): Result => ({ data, error: null });
const bad = (code = "23505"): Result => ({ data: null, error: { code, message: "refused" } });

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

describe("the admin gate", () => {
  it.each([
    ["listDirectory", () => contacts.listDirectory()],
    ["getContact", () => contacts.getContact(TOMAS)],
    ["createContact", () => contacts.createContact({ name: "Tomas" })],
    ["setContactArchived", () => contacts.setContactArchived(TOMAS, true)],
    ["deleteContact", () => contacts.deleteContact(TOMAS)],
    ["getOrganization", () => contacts.getOrganization(FENNIMOOR)],
    ["createOrganization", () => contacts.createOrganization({ name: "Fennimoor" })],
    ["updateOrganization", () => contacts.updateOrganization(FENNIMOOR, { name: "Fennimoor" })],
    ["addOrganizationDomain", () => contacts.addOrganizationDomain(FENNIMOOR, "fennimoor.example")],
    [
      "removeOrganizationDomain",
      () => contacts.removeOrganizationDomain(FENNIMOOR, "fennimoor.example"),
    ],
    ["setOrganizationArchived", () => contacts.setOrganizationArchived(FENNIMOOR, true)],
    ["deleteOrganization", () => contacts.deleteOrganization(FENNIMOOR)],
  ])("%s refuses without an admin session and touches nothing", async (_name, call) => {
    getAdminUser.mockResolvedValue(null);
    const ops = mockSupabase([]);
    const result = await call();
    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(ops).toHaveLength(0);
  });
});

describe("listDirectory", () => {
  it("reduces the last contact per person, counts each organisation's people, sorts by name", async () => {
    mockSupabase([
      ok([
        {
          id: TOMAS,
          name: "Tomas",
          job_title: null,
          phones: [],
          tags: [],
          archived_at: null,
          organizations: { id: FENNIMOOR, name: "Fennimoor" },
          contact_emails: [
            { email: "z@fennimoor.example", is_primary: false },
            { email: "tomas@fennimoor.example", is_primary: true },
          ],
          interaction_contacts: [
            { interactions: { occurred_at: "2026-12-01T10:00:00+00:00" } },
            { interactions: { occurred_at: "2026-12-09T10:00:00+00:00" } },
            { interactions: null },
          ],
        },
        {
          id: CLARA,
          name: "Clara",
          job_title: "TOC",
          phones: [],
          tags: [],
          archived_at: "2026-12-01T00:00:00+00:00",
          created_by: "atlas",
          organizations: null,
          contact_emails: [],
          interaction_contacts: [],
        },
      ]),
      ok([
        {
          id: FENNIMOOR,
          name: "Fennimoor",
          kind: "client",
          tax_id: null,
          tags: [],
          archived_at: null,
          organization_domains: [{ domain: "fennimoor.example" }],
        },
      ]),
    ]);
    const result = await contacts.listDirectory();
    if (!result.ok) throw new Error(result.error.message);
    expect(result.contacts.map((c) => [c.name, c.last_contact_at, c.archived])).toEqual([
      ["Clara", null, true],
      ["Tomas", "2026-12-09T10:00:00+00:00", false],
    ]);
    expect(result.contacts[1]?.emails[0]?.email).toBe("tomas@fennimoor.example");
    // Who added them travels to the list ("por Atlas").
    expect(result.contacts[0]?.created_by).toBe("atlas");
    expect(result.organizations).toEqual([
      {
        id: FENNIMOOR,
        name: "Fennimoor",
        kind: "client",
        tax_id: null,
        domains: ["fennimoor.example"],
        tags: [],
        archived: false,
        people: 1,
      },
    ]);
    expect(result.truncated).toBe(false);
  });

  it("says what failed in Portuguese, never the database's text", async () => {
    mockSupabase([bad("57014"), ok([])]);
    const result = await contacts.listDirectory();
    expect(result).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados demorou demasiado. Tenta novamente.",
      },
    });
  });
});

describe("getContact", () => {
  it("is not found for an id that is not a uuid, without a read", async () => {
    const ops = mockSupabase([]);
    expect(await contacts.getContact("organizacoes")).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(ops).toHaveLength(0);
  });

  it("reads the timeline by the person's links, with everyone who took part and the task's state", async () => {
    const ops = mockSupabase([
      ok({
        id: TOMAS,
        name: "Tomas",
        job_title: null,
        phones: [],
        notes_md: null,
        tags: [],
        archived_at: null,
        created_at: "2026-11-01T00:00:00+00:00",
        organizations: { id: OTHER, name: "Arquivada" },
        contact_emails: [],
        project_contacts: [
          {
            role: "decisor",
            is_primary: true,
            projects: { id: PROJECT, name: "Obra", status: "active" },
          },
        ],
      }),
      ok([
        { interaction_id: "i2", interactions: { occurred_at: "2026-12-01T10:00:00+00:00" } },
        { interaction_id: "i1", interactions: { occurred_at: "2026-12-09T10:00:00+00:00" } },
      ]),
      ok([{ id: FENNIMOOR, name: "Fennimoor" }]),
      ok([
        {
          id: "i1",
          kind: "call",
          occurred_at: "2026-12-09T10:00:00+00:00",
          projects: { id: PROJECT, name: "Obra" },
          tasks: { status: "done", deleted_at: null },
          interaction_contacts: [
            { contacts: { id: TOMAS, name: "Tomas" } },
            { contacts: { id: CLARA, name: "Clara" } },
          ],
        },
        {
          id: "i2",
          kind: "visit",
          occurred_at: "2026-12-01T10:00:00+00:00",
          projects: null,
          tasks: null,
          interaction_contacts: [{ contacts: { id: TOMAS, name: "Tomas" } }],
        },
      ]),
    ]);
    const result = await contacts.getContact(TOMAS);
    if (!result.ok) throw new Error(result.error.message);
    expect(ops[3]?.table).toBe("interactions");
    expect(ops[3]?.in).toEqual([["id", ["i1", "i2"]]]);
    const [first, second] = result.contact.conversations;
    expect(first?.people.map((p) => p.name)).toEqual(["Clara", "Tomas"]);
    expect(first?.follow_up_open).toBe(false);
    expect(first?.project).toEqual({ id: PROJECT, name: "Obra" });
    expect(second?.follow_up_open).toBeNull();
    expect(result.contact.projects).toEqual([
      { id: PROJECT, name: "Obra", status: "active", role: "decisor", is_primary: true },
    ]);
    // Their organisation is offered even when archived (not among the active ones).
    expect(result.organizations.map((o) => o.name)).toEqual(["Arquivada", "Fennimoor"]);
  });

  it("reads only the newest 100 conversations, so the id list stays short", async () => {
    const links = Array.from({ length: 150 }, (_, i) => ({
      interaction_id: `i${i}`,
      interactions: { occurred_at: new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString() },
    }));
    const ops = mockSupabase([
      ok({
        id: TOMAS,
        name: "Tomas",
        job_title: null,
        phones: [],
        notes_md: null,
        tags: [],
        archived_at: null,
        created_at: "2026-11-01T00:00:00+00:00",
        organizations: null,
        contact_emails: [],
        project_contacts: [],
      }),
      ok(links),
      ok([]),
      ok([]),
    ]);
    await contacts.getContact(TOMAS);
    const ids = ops[3]?.in?.[0]?.[1] as string[];
    expect(ids).toHaveLength(100);
    expect(ids[0]).toBe("i149");
    expect(ids).not.toContain("i49");
  });

  it("skips the timeline read when they have no conversations", async () => {
    const ops = mockSupabase([
      ok({
        id: TOMAS,
        name: "Tomas",
        job_title: null,
        phones: [],
        notes_md: null,
        tags: [],
        archived_at: null,
        created_at: "2026-11-01T00:00:00+00:00",
        organizations: null,
        contact_emails: [],
        project_contacts: [],
      }),
      ok([]),
      ok([]),
    ]);
    const result = await contacts.getContact(TOMAS);
    expect(result.ok && result.contact.conversations).toEqual([]);
    expect(ops.map((op) => op.table)).toEqual([
      "contacts",
      "interaction_contacts",
      "organizations",
    ]);
  });

  it("is not found when the row is gone", async () => {
    mockSupabase([ok(null), ok([]), ok([])]);
    expect(await contacts.getContact(TOMAS)).toMatchObject({ error: { code: "not_found" } });
  });
});

describe("createContact", () => {
  it("validates before it writes: a bad address is named", async () => {
    const ops = mockSupabase([]);
    const result = await contacts.createContact({ name: "Tomas", emails: ["tomas@"] });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "validation_failed", message: "Email inválido: tomas@" },
    });
    expect(ops).toHaveLength(0);
  });

  it("refuses an address someone else has, naming them", async () => {
    const ops = mockSupabase([
      ok([{ email: "tomas@fennimoor.example", contact_id: CLARA, contacts: { name: "Clara" } }]),
    ]);
    const result = await contacts.createContact({
      name: "Tomas",
      emails: ["Tomas@Fennimoor.example"],
    });
    expect(result).toMatchObject({
      error: { message: "O email tomas@fennimoor.example já pertence a Clara." },
    });
    expect(ops.map((op) => op.table)).toEqual(["contact_emails"]);
  });

  it("writes the person (with organisation, notes, tags), then their emails", async () => {
    const ops = mockSupabase([ok([]), ok({ id: TOMAS }), ok()]);
    const result = await contacts.createContact({
      name: " Tomas ",
      organization_id: FENNIMOOR,
      emails: ["tomas@fennimoor.example"],
      phones: ["912-345-678"],
      notes_md: "  ",
      tags: ["cliente", " Cliente ", ""],
    });
    expect(result).toEqual({ ok: true, id: TOMAS });
    expect(ops[1]?.insert).toEqual({
      name: "Tomas",
      job_title: null,
      phones: ["912 345 678"],
      organization_id: FENNIMOOR,
      notes_md: null,
      tags: ["cliente"],
    });
    expect(ops[2]?.insert).toEqual([
      { email: "tomas@fennimoor.example", contact_id: TOMAS, is_primary: true },
    ]);
  });

  it("deletes the person again when the emails fail", async () => {
    const ops = mockSupabase([ok([]), ok({ id: TOMAS }), bad(), ok()]);
    const result = await contacts.createContact({
      name: "Tomas",
      emails: ["tomas@fennimoor.example"],
    });
    expect(result).toMatchObject({ ok: false, error: { code: "internal_error" } });
    expect(ops[3]).toMatchObject({ table: "contacts", delete: true, eq: [["id", TOMAS]] });
  });
});

describe("updateContact (organisation, notes, tags)", () => {
  it("sets the organisation, clears the notes, replaces the tags", async () => {
    const ops = mockSupabase([ok([{ id: TOMAS }])]);
    const result = await updateContact(TOMAS, { organization_id: null, notes_md: "", tags: ["a"] });
    expect(result).toEqual({ ok: true });
    expect(ops[0]?.update).toEqual({ organization_id: null, notes_md: null, tags: ["a"] });
  });

  it("refuses more than 20 tags", async () => {
    mockSupabase([]);
    const tags = Array.from({ length: 21 }, (_, i) => `t${i}`);
    expect(await updateContact(TOMAS, { tags })).toMatchObject({
      error: { code: "validation_failed", message: "No máximo 20 etiquetas." },
    });
  });
});

describe("archive and delete a person", () => {
  it("archives with a timestamp and brings back with null", async () => {
    const ops = mockSupabase([ok([{ id: TOMAS }]), ok([{ id: TOMAS }])]);
    await contacts.setContactArchived(TOMAS, true);
    await contacts.setContactArchived(TOMAS, false);
    expect(ops[0]?.update).toEqual({ archived_at: expect.any(String) });
    expect(ops[1]?.update).toEqual({ archived_at: null });
  });

  it("deletes only the person row (the table keeps the conversations, D6)", async () => {
    const ops = mockSupabase([ok([{ id: TOMAS }])]);
    expect(await contacts.deleteContact(TOMAS)).toEqual({ ok: true });
    expect(ops).toEqual([{ table: "contacts", select: "id", delete: true, eq: [["id", TOMAS]] }]);
  });

  it("says when the person is already gone", async () => {
    mockSupabase([ok([])]);
    expect(await contacts.deleteContact(TOMAS)).toMatchObject({ error: { code: "not_found" } });
  });
});

describe("organisations", () => {
  it("tidies the NIF, the site and the phone before it writes", async () => {
    const ops = mockSupabase([ok({ id: FENNIMOOR })]);
    const result = await contacts.createOrganization({
      name: "Fennimoor",
      kind: "supplier",
      tax_id: "pt 509 999 990",
      website: "fennimoor.example",
      phone: "281-000-111",
    });
    expect(result).toEqual({ ok: true, id: FENNIMOOR });
    expect(ops[0]?.insert).toEqual({
      name: "Fennimoor",
      kind: "supplier",
      tax_id: "PT509999990",
      website: "https://fennimoor.example",
      phone: "281 000 111",
      notes_md: null,
      tags: [],
    });
  });

  it("refuses a NIF it cannot tidy, without writing", async () => {
    const ops = mockSupabase([]);
    expect(await contacts.createOrganization({ name: "Fennimoor", tax_id: "12" })).toMatchObject({
      error: { code: "validation_failed", message: "NIF inválido (5 a 20 letras ou algarismos)." },
    });
    expect(ops).toHaveLength(0);
  });

  it("names a duplicate in words", async () => {
    mockSupabase([bad("23505")]);
    expect(await contacts.createOrganization({ name: "fennimoor" })).toMatchObject({
      error: { message: "Já existe uma organização com esse nome." },
    });
  });

  it("an update sends only what changed; a blank site clears it", async () => {
    const ops = mockSupabase([ok([{ id: FENNIMOOR }])]);
    expect(await contacts.updateOrganization(FENNIMOOR, { website: "", kind: "partner" })).toEqual({
      ok: true,
    });
    expect(ops[0]?.update).toEqual({ website: null, kind: "partner" });
  });

  it("archives and deletes by id; a delete leaves the people to the table (set null)", async () => {
    const ops = mockSupabase([ok([{ id: FENNIMOOR }]), ok([{ id: FENNIMOOR }])]);
    await contacts.setOrganizationArchived(FENNIMOOR, true);
    await contacts.deleteOrganization(FENNIMOOR);
    expect(ops.map((op) => op.table)).toEqual(["organizations", "organizations"]);
    expect(ops[1]).toMatchObject({ delete: true, eq: [["id", FENNIMOOR]] });
  });
});

describe("addOrganizationDomain (ADR-0027 D2)", () => {
  it.each([
    ["gmail.com", "gmail.com é um domínio de webmail: não identifica uma organização."],
    ["@SAPO.pt", "sapo.pt é um domínio de webmail: não identifica uma organização."],
    [
      "https://www.Outlook.com/",
      "outlook.com é um domínio de webmail: não identifica uma organização.",
    ],
    ["not a domain", "Domínio inválido: not a domain"],
  ])("refuses %s without touching the database", async (raw, message) => {
    const ops = mockSupabase([]);
    expect(await contacts.addOrganizationDomain(FENNIMOOR, raw)).toEqual({
      ok: false,
      error: { code: "validation_failed", message, details: expect.anything() },
    });
    expect(ops).toHaveLength(0);
  });

  it("tidies the domain and inserts it", async () => {
    const ops = mockSupabase([ok(null), ok()]);
    expect(
      await contacts.addOrganizationDomain(FENNIMOOR, "https://www.Fennimoor.example/contactos"),
    ).toEqual({
      ok: true,
    });
    expect(ops[1]?.insert).toEqual({ domain: "fennimoor.example", organization_id: FENNIMOOR });
  });

  it("names the organisation that already has it", async () => {
    const ops = mockSupabase([
      ok({ domain: "fennimoor.example", organization_id: OTHER, organizations: { name: "Outra" } }),
    ]);
    expect(await contacts.addOrganizationDomain(FENNIMOOR, "fennimoor.example")).toMatchObject({
      error: {
        code: "validation_failed",
        message: "O domínio fennimoor.example já pertence a Outra.",
      },
    });
    expect(ops).toHaveLength(1);
  });

  it("is a no-op when it already has it", async () => {
    const ops = mockSupabase([
      ok({
        domain: "fennimoor.example",
        organization_id: FENNIMOOR,
        organizations: { name: "Fennimoor" },
      }),
    ]);
    expect(await contacts.addOrganizationDomain(FENNIMOOR, "fennimoor.example")).toEqual({
      ok: true,
    });
    expect(ops).toHaveLength(1);
  });

  it("removes a domain of this organisation only", async () => {
    const ops = mockSupabase([ok()]);
    expect(await contacts.removeOrganizationDomain(FENNIMOOR, "Fennimoor.example")).toEqual({
      ok: true,
    });
    expect(ops[0]).toMatchObject({
      delete: true,
      eq: [
        ["organization_id", FENNIMOOR],
        ["domain", "fennimoor.example"],
      ],
    });
  });
});
