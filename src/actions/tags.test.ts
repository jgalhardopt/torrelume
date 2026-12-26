import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const { createTag, deleteTag, setProjectTags, updateTag, updateTagPosition } =
  await import("./tags");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const PROJECT = "11111111-1111-4111-8111-111111111111";
const TAG_A = "44444444-4444-4444-8444-44444444444a";
const TAG_B = "44444444-4444-4444-8444-44444444444b";
const TAG_C = "44444444-4444-4444-8444-44444444444c";

const UNIQUE_VIOLATION = { code: "23505", message: "duplicate key value" };

type Result = { data: unknown; error: { message: string; code?: string } | null };
type Op = {
  table: string;
  update?: unknown;
  insert?: unknown;
  delete?: true;
  eq?: [string, unknown][];
  in?: [string, unknown];
};

/**
 * A chainable `supabase.from(...)` stand-in that records one `Op` per statement, so a test can
 * assert the *sequence* a diffing action performs (read → insert → delete), not just the last
 * call. `results` is consumed in order; the final entry answers every remaining statement.
 */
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
    in: (column: string, value: unknown) => ((current.in = [column, value]), builder),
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

describe("createTag", () => {
  it("derives the slug server-side and revalidates the canvas and settings", async () => {
    const { ops, from } = mockSupabase({ data: { id: TAG_A }, error: null });

    await expect(createTag({ name: "Clientes Ativos", colour: "orange" })).resolves.toEqual({
      ok: true,
      id: TAG_A,
    });

    expect(from).toHaveBeenCalledWith("tags");
    expect(ops[0]?.insert).toEqual({
      name: "Clientes Ativos",
      slug: "clientes-ativos",
      colour: "orange",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
  });

  it("defaults to teal and strips accents from the slug", async () => {
    const { ops } = mockSupabase({ data: { id: TAG_A }, error: null });

    await createTag({ name: "Orçamentos" });

    expect(ops[0]?.insert).toMatchObject({ slug: "orcamentos", colour: "teal" });
  });

  it("retries with a numeric suffix when the slug is taken", async () => {
    const { ops } = mockSupabase([
      { data: null, error: UNIQUE_VIOLATION },
      { data: { id: TAG_B }, error: null },
    ]);

    await expect(createTag({ name: "Cliente" })).resolves.toEqual({ ok: true, id: TAG_B });

    expect(ops).toHaveLength(2);
    expect(ops[1]?.insert).toMatchObject({ slug: "cliente-2" });
  });

  it("reports an exhausted retry loop as a duplicate name", async () => {
    mockSupabase({ data: null, error: UNIQUE_VIOLATION });

    const result = await createTag({ name: "Cliente" });

    expect(result).toEqual({
      ok: false,
      error: { code: "validation_failed", message: "Já existe uma etiqueta com esse nome." },
    });
  });

  it("refuses an unauthenticated caller before touching the database", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await createTag({ name: "Cliente" });

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("rejects an empty name and a colour outside the brand enum", async () => {
    mockSupabase({ data: null, error: null });

    const empty = await createTag({ name: "   " });
    expect(empty).toMatchObject({ ok: false, error: { code: "validation_failed" } });

    const colour = await createTag({
      name: "Cliente",
      colour: "#ff0000" as unknown as "teal",
    });
    expect(colour).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(createClient).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */

describe("updateTag", () => {
  it("renames without rewriting the slug", async () => {
    const { ops } = mockSupabase({ data: [{ id: TAG_A }], error: null });

    await expect(updateTag(TAG_A, { name: "Clientes" })).resolves.toEqual({ ok: true });

    expect(ops[0]?.update).toEqual({ name: "Clientes" });
    expect(ops[0]?.eq).toEqual([["id", TAG_A]]);
  });

  it("recolours on its own", async () => {
    const { ops } = mockSupabase({ data: [{ id: TAG_A }], error: null });

    await updateTag(TAG_A, { colour: "muted" });

    expect(ops[0]?.update).toEqual({ colour: "muted" });
  });

  it("turns the case-insensitive name collision into a validation error", async () => {
    mockSupabase({ data: null, error: UNIQUE_VIOLATION });

    await expect(updateTag(TAG_A, { name: "cliente" })).resolves.toEqual({
      ok: false,
      error: { code: "validation_failed", message: "Já existe uma etiqueta com esse nome." },
    });
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    await expect(updateTag(TAG_A, { name: "Cliente" })).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("rejects a malformed id and an empty patch, and reports a hidden row as not_found", async () => {
    mockSupabase({ data: [], error: null });

    await expect(updateTag("not-a-uuid", { name: "Cliente" })).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    await expect(updateTag(TAG_A, {})).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    await expect(updateTag(TAG_A, { name: "Cliente" })).resolves.toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });
});

/* -------------------------------------------------------------------------- */

describe("deleteTag", () => {
  it("deletes by id and revalidates", async () => {
    const { ops } = mockSupabase({ data: [{ id: TAG_A }], error: null });

    await expect(deleteTag(TAG_A)).resolves.toEqual({ ok: true });

    expect(ops[0]).toMatchObject({ table: "tags", delete: true, eq: [["id", TAG_A]] });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("refuses an unauthenticated caller and a malformed id", async () => {
    getAdminUser.mockResolvedValue(null);
    await expect(deleteTag(TAG_A)).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });

    getAdminUser.mockResolvedValue(ADMIN);
    mockSupabase({ data: [], error: null });
    await expect(deleteTag("nope")).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
  });

  it("reports an already-deleted tag as not_found", async () => {
    mockSupabase({ data: [], error: null });

    await expect(deleteTag(TAG_A)).resolves.toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */

describe("setProjectTags", () => {
  it("inserts only what is new and deletes only what is gone", async () => {
    const { ops } = mockSupabase([
      { data: [{ tag_id: TAG_A }, { tag_id: TAG_B }], error: null },
      { data: null, error: null },
      { data: null, error: null },
    ]);

    await expect(setProjectTags(PROJECT, [TAG_B, TAG_C])).resolves.toEqual({ ok: true });

    expect(ops[0]).toMatchObject({ table: "project_tags", eq: [["project_id", PROJECT]] });
    expect(ops[1]?.insert).toEqual([{ project_id: PROJECT, tag_id: TAG_C }]);
    expect(ops[2]).toMatchObject({ delete: true, in: ["tag_id", [TAG_A]] });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("writes nothing when the set is already correct", async () => {
    const { ops } = mockSupabase({ data: [{ tag_id: TAG_A }], error: null });

    await expect(setProjectTags(PROJECT, [TAG_A])).resolves.toEqual({ ok: true });

    expect(ops).toHaveLength(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("clears every tag when given an empty list", async () => {
    const { ops } = mockSupabase([
      { data: [{ tag_id: TAG_A }], error: null },
      { data: null, error: null },
    ]);

    await expect(setProjectTags(PROJECT, [])).resolves.toEqual({ ok: true });

    expect(ops[1]).toMatchObject({ delete: true, in: ["tag_id", [TAG_A]] });
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    await expect(setProjectTags(PROJECT, [TAG_A])).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("rejects a malformed project or tag id", async () => {
    mockSupabase({ data: [], error: null });

    await expect(setProjectTags("nope", [TAG_A])).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    await expect(setProjectTags(PROJECT, ["nope"])).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("passes a database failure through as internal_error", async () => {
    mockSupabase({ data: null, error: { message: "boom" } });

    await expect(setProjectTags(PROJECT, [TAG_A])).resolves.toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
  });
});

/* -------------------------------------------------------------------------- */

describe("updateTagPosition", () => {
  it("writes both coordinates into the jsonb column", async () => {
    const { ops } = mockSupabase({ data: [{ id: TAG_A }], error: null });

    await expect(updateTagPosition(TAG_A, { x: 120.5, y: -40 })).resolves.toEqual({ ok: true });

    expect(ops[0]).toMatchObject({ table: "tags", eq: [["id", TAG_A]] });
    expect(ops[0]?.update).toEqual({ position: { x: 120.5, y: -40 } });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    await expect(updateTagPosition(TAG_A, { x: 1, y: 2 })).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("rejects a non-uuid id and a non-finite coordinate", async () => {
    mockSupabase({ data: [], error: null });

    await expect(updateTagPosition("nope", { x: 1, y: 2 })).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    await expect(updateTagPosition(TAG_A, { x: Number.NaN, y: 2 })).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    await expect(updateTagPosition(TAG_A, { x: 1e12, y: 2 })).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
  });

  it("reports a row RLS hid as not_found", async () => {
    mockSupabase({ data: [], error: null });

    await expect(updateTagPosition(TAG_A, { x: 1, y: 2 })).resolves.toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });
});
