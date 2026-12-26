import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `src/actions/regions.ts`.
 *
 * Shaped like `./boards.test.ts` minus the storage double (a region has no image): a chainable
 * `from(...)` stand-in that records one `Op` per statement, so what the action actually sent is
 * assertable rather than inferred.
 */
const getAdminUser = vi.fn();
const createClient = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const { createRegion, deleteRegion, updateRegion, updateRegionBounds } = await import("./regions");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const REGION = "66666666-6666-4666-8666-666666666661";

type Result = { data: unknown; error: { message: string; code?: string } | null };
type Op = {
  table: string;
  update?: unknown;
  insert?: unknown;
  delete?: true;
  eq?: [string, unknown][];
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

const BOX = { x: 10, y: 20, width: 480, height: 320 };

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

/* -------------------------------------------------------------------------- */

describe("createRegion", () => {
  it("inserts the box with the column defaults for everything unnamed", async () => {
    const { ops } = mockSupabase({ data: { id: REGION }, error: null });

    const result = await createRegion(BOX);

    expect(result).toEqual({ ok: true, id: REGION });
    expect(ops[0]?.table).toBe("regions");
    // `opacity` and `z_index` are deliberately absent: a new region always starts at the values
    // the migration decides, and is tuned in the dialog afterwards.
    expect(ops[0]?.insert).toEqual({ title: "", colour: "teal", ...BOX });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("accepts a title and a colour when the caller has them", async () => {
    const { ops } = mockSupabase({ data: { id: REGION }, error: null });

    await createRegion({ ...BOX, title: "  Studio  ", colour: "orange" });

    expect(ops[0]?.insert).toMatchObject({ title: "Studio", colour: "orange" });
  });

  it("refuses a box under the 120 px floor the migration also enforces", async () => {
    mockSupabase({ data: { id: REGION }, error: null });

    const result = await createRegion({ ...BOX, width: 119 });

    expect(result).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "validation_failed" }),
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses a colour outside the closed enum and a non-finite coordinate", async () => {
    mockSupabase({ data: { id: REGION }, error: null });

    await expect(createRegion({ ...BOX, colour: "chartreuse" as never })).resolves.toMatchObject({
      ok: false,
    });
    await expect(createRegion({ ...BOX, x: Number.NaN })).resolves.toMatchObject({ ok: false });
  });

  it("is refused without an admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    mockSupabase({ data: { id: REGION }, error: null });

    const result = await createRegion(BOX);

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("updateRegion", () => {
  it("sends only the fields the patch names", async () => {
    const { ops } = mockSupabase({ data: [{ id: REGION }], error: null });

    const result = await updateRegion(REGION, { colour: "terracotta" });

    expect(result).toEqual({ ok: true });
    expect(ops[0]?.update).toEqual({ colour: "terracotta" });
    expect(ops[0]?.eq).toEqual([["id", REGION]]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("rounds the opacity to the two decimals `numeric(3,2)` stores", async () => {
    const { ops } = mockSupabase({ data: [{ id: REGION }], error: null });

    await updateRegion(REGION, { opacity: 0.2349 });

    expect(ops[0]?.update).toEqual({ opacity: 0.23 });
  });

  it("refuses an opacity outside 0.02-0.60 at either end", async () => {
    mockSupabase({ data: [{ id: REGION }], error: null });

    await expect(updateRegion(REGION, { opacity: 0.01 })).resolves.toMatchObject({ ok: false });
    await expect(updateRegion(REGION, { opacity: 0.7 })).resolves.toMatchObject({ ok: false });
  });

  it("refuses an empty patch and a non-integer z-order", async () => {
    mockSupabase({ data: [{ id: REGION }], error: null });

    await expect(updateRegion(REGION, {})).resolves.toMatchObject({
      ok: false,
      error: expect.objectContaining({ code: "validation_failed" }),
    });
    await expect(updateRegion(REGION, { z_index: 1.5 })).resolves.toMatchObject({ ok: false });
  });

  it("reports a region that is no longer there", async () => {
    mockSupabase({ data: [], error: null });

    await expect(updateRegion(REGION, { title: "x" })).resolves.toEqual({
      ok: false,
      error: { code: "not_found", message: "Região não encontrada." },
    });
  });

  it("is refused without an admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    await expect(updateRegion(REGION, { title: "x" })).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
  });
});

describe("updateRegionBounds", () => {
  it("writes all four columns together", async () => {
    const { ops } = mockSupabase({ data: [{ id: REGION }], error: null });

    const result = await updateRegionBounds(REGION, BOX);

    expect(result).toEqual({ ok: true });
    expect(ops[0]?.table).toBe("regions");
    expect(ops[0]?.update).toEqual(BOX);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("refuses a box under the floor, so a resize can never outrun the check constraint", async () => {
    mockSupabase({ data: [{ id: REGION }], error: null });

    await expect(updateRegionBounds(REGION, { ...BOX, height: 10 })).resolves.toMatchObject({
      ok: false,
      error: expect.objectContaining({ code: "validation_failed" }),
    });
  });

  it("refuses a malformed id", async () => {
    mockSupabase({ data: [{ id: REGION }], error: null });
    await expect(updateRegionBounds("not-a-uuid", BOX)).resolves.toMatchObject({ ok: false });
  });

  it("surfaces a database failure as internal_error", async () => {
    mockSupabase({ data: null, error: { message: "boom" } });

    await expect(updateRegionBounds(REGION, BOX)).resolves.toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
  });

  it("is refused without an admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    await expect(updateRegionBounds(REGION, BOX)).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
  });
});

describe("deleteRegion", () => {
  it("deletes by id and revalidates the canvas", async () => {
    const { ops } = mockSupabase({ data: [{ id: REGION }], error: null });

    const result = await deleteRegion(REGION);

    expect(result).toEqual({ ok: true });
    expect(ops[0]).toMatchObject({ table: "regions", delete: true, eq: [["id", REGION]] });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("reports a region another tab already removed", async () => {
    mockSupabase({ data: [], error: null });

    await expect(deleteRegion(REGION)).resolves.toEqual({
      ok: false,
      error: { code: "not_found", message: "Região não encontrada." },
    });
  });

  it("refuses a malformed id, and is refused without an admin session", async () => {
    mockSupabase({ data: [{ id: REGION }], error: null });
    await expect(deleteRegion("nope")).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed", message: "Região inválida." },
    });

    getAdminUser.mockResolvedValue(null);
    await expect(deleteRegion(REGION)).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
  });
});
