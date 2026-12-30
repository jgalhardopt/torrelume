import { beforeEach, describe, expect, it, vi } from "vitest";

import { asInstance } from "@/test/with-instance";

/**
 * `src/actions/crm.ts`. The chainable `from(...)` stand-in of `./notes.test.ts`, one
 * `Op` per statement, so the order of the writes (and what a failure undoes) is assertable.
 */
const getAdminUser = vi.fn();
const createClient = vi.fn();
const createTask = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson: getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/actions/tasks", () => ({ createTask }));

const {
  addNewContactToProject,
  linkContact,
  listProjectConversations,
  logInteraction,
  unlinkContact,
  updateContact,
  updateProjectContact,
} = await import("./crm");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const PROJECT = "11111111-1111-4111-8111-111111111111";
const TOMAS = "22222222-2222-4222-8222-222222222222";
const CLARA = "33333333-3333-4333-8333-333333333333";
const TALK = "44444444-4444-4444-8444-444444444444";
const TASK = "55555555-5555-4555-8555-555555555555";

type Result = { data: unknown; error: { code?: string; message: string } | null };
type Op = {
  table: string;
  update?: unknown;
  insert?: unknown;
  upsert?: unknown;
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
    upsert: (values: unknown) => ((current.upsert = values), builder),
    delete: () => ((current.delete = true), builder),
    select: () => builder,
    eq: (column: string, value: unknown) => ((current.eq ??= []).push([column, value]), builder),
    in: (column: string, value: unknown) => ((current.in ??= []).push([column, value]), builder),
    is: () => builder,
    ilike: () => builder,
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
  it("refuses without an admin session and touches nothing", async () => {
    getAdminUser.mockResolvedValue(null);
    const ops = mockSupabase([]);
    const result = await logInteraction({ kind: "visit" });
    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: expect.any(String) },
    });
    expect(ops).toHaveLength(0);
  });
});

describe("addNewContactToProject", () => {
  it("refuses an address someone else has, naming them, before writing anything", async () => {
    const ops = mockSupabase([
      ok([{ email: "tomas@fennimoor.example", contact_id: CLARA, contacts: { name: "Clara" } }]),
    ]);
    const result = await addNewContactToProject({
      project_id: PROJECT,
      name: "Tomas",
      emails: ["Tomas@Fennimoor.example"],
    });
    expect(result).toMatchObject({
      ok: false,
      error: { message: "O email tomas@fennimoor.example já pertence a Clara." },
    });
    expect(ops.map((op) => op.table)).toEqual(["contact_emails"]);
  });

  it("contact, then emails (the first principal), then the principal cleared, then the link", async () => {
    const ops = mockSupabase([ok([]), ok({ id: TOMAS }), ok(), ok(), ok()]);
    const result = await addNewContactToProject({
      project_id: PROJECT,
      name: "Tomas",
      emails: ["tomas@fennimoor.example", "geral@fennimoor.example"],
      phones: ["912-345-678"],
      role: "decisor",
      is_primary: true,
    });
    expect(result).toEqual({ ok: true, id: TOMAS });
    expect(ops.map((op) => op.table)).toEqual([
      "contact_emails",
      "contacts",
      "contact_emails",
      "project_contacts",
      "project_contacts",
    ]);
    expect(ops[1]?.insert).toEqual({ name: "Tomas", job_title: null, phones: ["912 345 678"] });
    expect(ops[2]?.insert).toEqual([
      { email: "tomas@fennimoor.example", contact_id: TOMAS, is_primary: true },
      { email: "geral@fennimoor.example", contact_id: TOMAS, is_primary: false },
    ]);
    expect(ops[3]?.update).toEqual({ is_primary: false });
    expect(ops[4]?.insert).toEqual({
      project_id: PROJECT,
      contact_id: TOMAS,
      role: "decisor",
      is_primary: true,
    });
  });

  it("deletes the new contact again when its emails cannot be saved", async () => {
    const ops = mockSupabase([ok([]), ok({ id: TOMAS }), bad(), ok()]);
    const result = await addNewContactToProject({
      project_id: PROJECT,
      name: "Tomas",
      emails: ["tomas@fennimoor.example"],
    });
    expect(result.ok).toBe(false);
    expect(ops.at(-1)).toMatchObject({ table: "contacts", delete: true, eq: [["id", TOMAS]] });
  });

  it("deletes the new contact again when the project link fails", async () => {
    const ops = mockSupabase([ok({ id: TOMAS }), bad("23503"), ok()]);
    const result = await addNewContactToProject({ project_id: PROJECT, name: "Tomas" });
    expect(result.ok).toBe(false);
    expect(ops.map((op) => op.table)).toEqual(["contacts", "project_contacts", "contacts"]);
    expect(ops[2]?.delete).toBe(true);
  });
});

describe("addNewContactToProject by another person", () => {
  const input = {
    project_id: PROJECT,
    name: "Tomas",
    emails: ["tomas@fennimoor.example"],
    role: "decisor",
  };
  const act = async (error: { code: string; message: string } | null) => {
    getAdminUser.mockResolvedValue({ ...ADMIN, role: "member" });
    const ops = mockSupabase([ok([])]);
    const rpc = vi.fn(async () => ({ data: error === null ? TOMAS : null, error }));
    createClient.mockResolvedValue({ ...(await createClient()), rpc });
    const result = await addNewContactToProject(input);
    // Only the check of the addresses: the rest is one function, all or nothing.
    expect(ops.map((op) => op.table)).toEqual(["contact_emails"]);
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "person_new_contact",
      expect.objectContaining({ p_project_id: PROJECT, p_emails: input.emails }),
    );
    return result;
  };

  it("makes the card, its addresses and the link in one step", async () => {
    expect(await act(null)).toEqual({ ok: true, id: TOMAS });
  });

  it("says that an address is taken, also by a card out of their sight", async () => {
    expect(await act({ code: "23505", message: "duplicate" })).toMatchObject({
      ok: false,
      error: { details: { reason: "email_taken" } },
    });
  });

  it("says that they may not", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await act({ code: "42501", message: "row-level security" })).ok).toBe(false);
  });
});

describe("a card that may be read and not changed", () => {
  it("does not say that its addresses were saved", async () => {
    mockSupabase([
      ok([]), // nobody else has it
      ok([{ email: "a@fennimoor.example" }, { email: "b@fennimoor.example" }]),
      ok(),
      ok([]), // the row rules let no row through
    ]);
    expect((await updateContact(TOMAS, { emails: ["a@fennimoor.example"] })).ok).toBe(false);
  });

  it("nor that a person left the project", async () => {
    getAdminUser.mockResolvedValue({ ...ADMIN, role: "member" });
    mockSupabase([ok([])]);
    expect(await unlinkContact(PROJECT, TOMAS)).toMatchObject({ error: { code: "not_found" } });
  });
});

describe("linkContact / updateProjectContact", () => {
  it("clears the old principal before making someone principal", async () => {
    const ops = mockSupabase([ok(), ok()]);
    await linkContact({
      project_id: PROJECT,
      contact_id: TOMAS,
      role: "cliente",
      is_primary: true,
    });
    expect(ops[0]).toMatchObject({ table: "project_contacts", update: { is_primary: false } });
    expect(ops[1]?.upsert).toEqual({
      project_id: PROJECT,
      contact_id: TOMAS,
      role: "cliente",
      is_primary: true,
    });
  });

  it("says when the person is no longer in the project", async () => {
    mockSupabase([ok([])]);
    const result = await updateProjectContact(PROJECT, TOMAS, { role: "decisor" });
    expect(result).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("updateContact emails", () => {
  it("adds before it removes, and marks the first address principal", async () => {
    const ops = mockSupabase([
      ok([]), // owners check
      ok([{ email: "old@fennimoor.example" }, { email: "tomas@fennimoor.example" }]), // current
      ok(), // insert added: first, so a taken address changes nothing
      ok(), // no principal
      ok(), // first principal
      ok(), // delete removed
    ]);
    const result = await updateContact(TOMAS, {
      emails: ["Tomas@fennimoor.example", "novo@fennimoor.example"],
    });
    expect(result).toEqual({ ok: true });
    expect(
      ops.map((op) => [op.table, op.update ?? op.insert ?? (op.delete ? "delete" : "select")]),
    ).toEqual([
      ["contact_emails", "select"],
      ["contact_emails", "select"],
      ["contact_emails", [{ email: "novo@fennimoor.example", contact_id: TOMAS }]],
      ["contact_emails", { is_primary: false }],
      ["contact_emails", { is_primary: true }],
      ["contact_emails", "delete"],
    ]);
    expect(ops[4]?.eq).toEqual([
      ["email", "tomas@fennimoor.example"],
      ["contact_id", TOMAS],
    ]);
    expect(ops[5]?.in).toEqual([["email", ["old@fennimoor.example"]]]);
  });

  it("an address taken meanwhile stops before the principal is touched", async () => {
    const ops = mockSupabase([
      ok([]), // owners check
      ok([{ email: "tomas@fennimoor.example" }]), // current
      bad("23505"), // insert added: someone took it meanwhile
    ]);
    const result = await updateContact(TOMAS, {
      emails: ["tomas@fennimoor.example", "novo@fennimoor.example"],
    });
    expect(result.ok).toBe(false);
    expect(ops.some((op) => op.update !== undefined)).toBe(false);
  });
});

describe("logInteraction", () => {
  it("Alex is the author; the browser cannot set Atlas's summary", async () => {
    const ops = mockSupabase([ok({ id: TALK }), ok()]);
    const result = await logInteraction({
      kind: "call",
      direction: "out",
      outcome: "connected",
      duration_min: 12,
      occurred_at: "2026-12-10T10:00:00Z",
      summary_md: "Fica de mandar o orçamento.",
      project_id: PROJECT,
      contact_ids: [TOMAS],
      source: "voice",
      ...({ ai_summary_md: "forged", created_by: "atlas" } as object),
    });
    expect(result).toEqual({ ok: true, id: TALK, taskId: null });
    const insert = ops[0]?.insert as Record<string, unknown>;
    expect(insert).toMatchObject({
      kind: "call",
      direction: "out",
      created_by: "owner",
      source: "voice",
    });
    expect(insert).not.toHaveProperty("ai_summary_md");
    expect(ops[1]).toMatchObject({
      table: "interaction_contacts",
      insert: [{ interaction_id: TALK, contact_id: TOMAS }],
    });
  });

  it("removes the conversation again when its participants cannot be saved", async () => {
    const ops = mockSupabase([ok({ id: TALK }), bad("23503"), ok()]);
    const result = await logInteraction({ kind: "visit", contact_ids: [TOMAS] });
    expect(result.ok).toBe(false);
    expect(ops.at(-1)).toMatchObject({ table: "interactions", delete: true, eq: [["id", TALK]] });
  });

  it("creates the follow-up task due at 18:00 Lisbon and links it", async () => {
    createTask.mockResolvedValue({ ok: true, id: TASK });
    const ops = mockSupabase([ok({ id: TALK }), ok()]);
    const result = await logInteraction({
      kind: "meeting",
      project_id: PROJECT,
      next_step: "Enviar proposta",
      next_step_due: "2026-07-10",
      create_follow_up: true,
    });
    expect(result).toEqual({ ok: true, id: TALK, taskId: TASK });
    expect(createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        project_id: PROJECT,
        title: "Enviar proposta",
        deadline_at: "2026-07-10T17:00:00.000Z",
      }),
    );
    expect(ops[1]).toMatchObject({ table: "interactions", update: { follow_up_task_id: TASK } });
  });

  it("keeps the conversation when the task fails, and says so", async () => {
    createTask.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "sem rede" },
    });
    mockSupabase([ok({ id: TALK })]);
    const result = await logInteraction({
      kind: "visit",
      project_id: PROJECT,
      next_step: "Ligar",
      create_follow_up: true,
    });
    expect(result).toEqual({
      ok: true,
      id: TALK,
      taskId: null,
      warning: "Registado, mas a tarefa não foi criada: sem rede",
    });
  });
});

describe("listProjectConversations", () => {
  it("flattens who took part, by name", async () => {
    mockSupabase([
      ok([
        {
          id: TALK,
          kind: "call",
          interaction_contacts: [
            { contacts: { id: TOMAS, name: "Tomas" } },
            { contacts: { id: CLARA, name: "Clara" } },
          ],
        },
      ]),
      ok([{ id: "e", title: "Visita à obra" }]),
    ]);
    const result = await listProjectConversations(PROJECT);
    expect(result.ok && result.conversations[0]?.people.map((p) => p.name)).toEqual([
      "Clara",
      "Tomas",
    ]);
    expect(result.ok && result.events).toHaveLength(1);
  });
});

describe.each([
  { zone: "America/New_York", summer: "2026-07-10T22:00:00.000Z" },
  { zone: "Asia/Kolkata", summer: "2026-07-10T12:30:00.000Z" },
])("a follow-up in $zone", ({ zone, summer }) => {
  asInstance({ timeZone: zone });
  it("is due at 18:00 on its own clock", async () => {
    createTask.mockResolvedValue({ ok: true, id: TASK });
    mockSupabase([ok({ id: TALK }), ok()]);
    await logInteraction({
      kind: "meeting",
      project_id: PROJECT,
      next_step: "Send the quote",
      next_step_due: "2026-07-10",
      create_follow_up: true,
    });
    expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ deadline_at: summer }));
  });
});
