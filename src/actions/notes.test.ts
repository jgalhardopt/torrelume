import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `src/actions/notes.ts`.
 *
 * Same chainable `from(...)` stand-in as `./regions.test.ts`: one `Op` per statement, so what the
 * action actually sent is assertable rather than inferred.
 */
const getAdminUser = vi.fn();
const createClient = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson: getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const { createNote, deleteNote, listNotes, updateNote } = await import("./notes");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOTE = "77777777-7777-4777-8777-777777777771";

type Result = { data: unknown; error: { message: string } | null };
type Op = {
  table: string;
  update?: unknown;
  insert?: unknown;
  delete?: true;
  eq?: [string, unknown][];
  contains?: [string, unknown][];
  order?: unknown;
  limit?: number;
};

function mockSupabase(results: Result | Result[]) {
  const queue = Array.isArray(results) ? [...results] : [results];
  const ops: Op[] = [];
  let current: Op = { table: "" };

  const next = (): Result => (queue.length > 1 ? queue.shift()! : queue[0]!);

  const builder: Record<string, unknown> = {
    update: (values: unknown) => ((current.update = values), builder),
    insert: (values: unknown) => ((current.insert = values), builder),
    delete: () => ((current.delete = true), builder),
    select: () => builder,
    eq: (column: string, value: unknown) => ((current.eq ??= []).push([column, value]), builder),
    contains: (column: string, value: unknown) => (
      (current.contains ??= []).push([column, value]),
      builder
    ),
    order: (column: string, options: unknown) => ((current.order = [column, options]), builder),
    limit: (value: number) => ((current.limit = value), builder),
    maybeSingle: () => Promise.resolve(next()),
    then: (resolve: (value: Result) => unknown) => Promise.resolve(next()).then(resolve),
  };

  const from = vi.fn((table: string) => {
    current = { table };
    ops.push(current);
    return builder;
  });

  createClient.mockResolvedValue({ from });
  return { ops, from };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

/* -------------------------------------------------------------------------- */

describe("createNote", () => {
  it("inserts the note with the admin authorship and the column defaults", async () => {
    const { ops } = mockSupabase({ data: { id: NOTE }, error: null });

    const result = await createNote(PROJECT, { body_md: "  Reunião com o cliente  " });

    expect(result).toEqual({ ok: true, id: NOTE });
    expect(ops[0]?.table).toBe("project_notes");
    expect(ops[0]?.insert).toEqual({
      project_id: PROJECT,
      body_md: "Reunião com o cliente",
      category: "note",
      tags: [],
      source: "text",
      author_kind: "admin",
      author_label: "admin",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("normalises the tags: trimmed, lowercased, de-duplicated, capped at ten", async () => {
    const { ops } = mockSupabase({ data: { id: NOTE }, error: null });

    await createNote(PROJECT, {
      body_md: "x",
      category: "decision",
      tags: ["  Infra ", "infra", "#Cliente", ...Array.from({ length: 12 }, (_, i) => `t${i}`)],
    });

    const insert = ops[0]?.insert as Record<string, unknown>;
    expect(insert.category).toBe("decision");
    expect(insert.tags).toEqual([
      "infra",
      "cliente",
      "t0",
      "t1",
      "t2",
      "t3",
      "t4",
      "t5",
      "t6",
      "t7",
    ]);
  });

  it("records a dictated note as source 'voice'", async () => {
    const { ops } = mockSupabase({ data: { id: NOTE }, error: null });

    await createNote(PROJECT, { body_md: "ditado", source: "voice" });

    expect((ops[0]?.insert as Record<string, unknown>).source).toBe("voice");
  });

  it("refuses an empty body, an over-long body, a bad category and 'api' as a source", async () => {
    mockSupabase({ data: { id: NOTE }, error: null });

    await expect(createNote(PROJECT, { body_md: "   " })).resolves.toMatchObject({
      ok: false,
      error: expect.objectContaining({ code: "validation_failed" }),
    });
    await expect(createNote(PROJECT, { body_md: "x".repeat(20_001) })).resolves.toMatchObject({
      ok: false,
    });
    await expect(
      createNote(PROJECT, { body_md: "x", category: "rant" as never }),
    ).resolves.toMatchObject({ ok: false });
    // `api` means "an agent posted this over HTTP", which a Server Action never is.
    await expect(
      createNote(PROJECT, { body_md: "x", source: "api" as never }),
    ).resolves.toMatchObject({ ok: false });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses a malformed project id", async () => {
    mockSupabase({ data: { id: NOTE }, error: null });
    await expect(createNote("nope", { body_md: "x" })).resolves.toMatchObject({ ok: false });
  });

  it("is refused without an admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    mockSupabase({ data: { id: NOTE }, error: null });

    await expect(createNote(PROJECT, { body_md: "x" })).resolves.toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("updateNote", () => {
  it("sends only the fields the patch names", async () => {
    const { ops } = mockSupabase({ data: [{ id: NOTE }], error: null });

    const result = await updateNote(NOTE, { category: "issue" });

    expect(result).toEqual({ ok: true });
    expect(ops[0]?.update).toEqual({ category: "issue" });
    expect(ops[0]?.eq).toEqual([["id", NOTE]]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("normalises tags on the way through", async () => {
    const { ops } = mockSupabase({ data: [{ id: NOTE }], error: null });

    await updateNote(NOTE, { tags: ["#Obra", "obra", " Cliente "] });

    expect(ops[0]?.update).toEqual({ tags: ["obra", "cliente"] });
  });

  it("refuses an empty patch", async () => {
    mockSupabase({ data: [{ id: NOTE }], error: null });

    await expect(updateNote(NOTE, {})).resolves.toMatchObject({
      ok: false,
      error: expect.objectContaining({ code: "validation_failed" }),
    });
  });

  it("reports a note another tab already removed", async () => {
    mockSupabase({ data: [], error: null });

    await expect(updateNote(NOTE, { body_md: "x" })).resolves.toEqual({
      ok: false,
      error: { code: "not_found", message: "Nota não encontrada." },
    });
  });

  it("surfaces a database failure as internal_error, and is refused without a session", async () => {
    mockSupabase({ data: null, error: { message: "boom" } });
    await expect(updateNote(NOTE, { body_md: "x" })).resolves.toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });

    getAdminUser.mockResolvedValue(null);
    await expect(updateNote(NOTE, { body_md: "x" })).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
  });
});

describe("deleteNote", () => {
  it("deletes by id and revalidates the canvas", async () => {
    const { ops } = mockSupabase({ data: [{ id: NOTE }], error: null });

    expect(await deleteNote(NOTE)).toEqual({ ok: true });
    expect(ops[0]).toMatchObject({ table: "project_notes", delete: true, eq: [["id", NOTE]] });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("refuses a malformed id, reports a missing note, and is refused without a session", async () => {
    mockSupabase({ data: [], error: null });
    await expect(deleteNote("nope")).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed", message: "Nota inválida." },
    });
    await expect(deleteNote(NOTE)).resolves.toMatchObject({
      ok: false,
      error: { code: "not_found", message: "Nota não encontrada." },
    });

    getAdminUser.mockResolvedValue(null);
    await expect(deleteNote(NOTE)).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
  });
});

describe("listNotes", () => {
  it("reads one project's notes newest first, capped at 200 by default", async () => {
    const row = { id: NOTE, project_id: PROJECT };
    const { ops } = mockSupabase({ data: [row], error: null });

    const result = await listNotes(PROJECT);

    expect(result).toEqual({ ok: true, notes: [row] });
    expect(ops[0]?.table).toBe("project_notes");
    expect(ops[0]?.eq).toEqual([["project_id", PROJECT]]);
    expect(ops[0]?.order).toEqual(["created_at", { ascending: false }]);
    expect(ops[0]?.limit).toBe(200);
  });

  it("filters by category and by a normalised tag", async () => {
    const { ops } = mockSupabase({ data: [], error: null });

    await listNotes(PROJECT, { category: "meeting", tag: "  #Infra ", limit: 10 });

    expect(ops[0]?.eq).toEqual([
      ["project_id", PROJECT],
      ["category", "meeting"],
    ]);
    // Stored tags are lowercase, so `#Infra` has to become `infra` or the filter finds nothing.
    expect(ops[0]?.contains).toEqual([["tags", ["infra"]]]);
    expect(ops[0]?.limit).toBe(10);
  });

  it("treats a tag that normalises to nothing as no filter at all", async () => {
    const { ops } = mockSupabase({ data: [], error: null });

    await listNotes(PROJECT, { tag: "#" });

    expect(ops[0]?.contains).toBeUndefined();
  });

  it("refuses a bad filter and is refused without an admin session", async () => {
    mockSupabase({ data: [], error: null });
    await expect(listNotes(PROJECT, { limit: 0 })).resolves.toMatchObject({
      ok: false,
      error: expect.objectContaining({ code: "validation_failed" }),
    });

    getAdminUser.mockResolvedValue(null);
    await expect(listNotes(PROJECT)).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
  });
});
