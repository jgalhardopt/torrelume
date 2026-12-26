import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `src/actions/boards.ts`.
 *
 * Shaped like `./tags.test.ts` (a chainable `from(...)` stand-in that records one `Op` per
 * statement, so the *sequence* a diffing action performs is assertable) plus `./covers.test.ts`'s
 * storage double, because the image trio runs on the service-role client.
 */
const getAdminUser = vi.fn();
const createClient = vi.fn();
const createServiceClient = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const {
  addProjectToBoard,
  commitBoardImage,
  createBoard,
  createBoardImageUploadUrls,
  deleteBoard,
  removeBoardImage,
  removeProjectFromBoard,
  setBoardProjects,
  setProjectBoards,
  signedBoardImageUrl,
  updateBoard,
  updateBoardLink,
  updateBoardNodeStyle,
  updateBoardPosition,
} = await import("./boards");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const PROJECT_A = "11111111-1111-4111-8111-11111111111a";
const PROJECT_B = "11111111-1111-4111-8111-11111111111b";
const BOARD = "55555555-5555-4555-8555-555555555551";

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

/** The service client: the same `from(...)` builder plus a storage double. */
function mockService(
  results: Result | Result[],
  storage: {
    list?: Result;
    remove?: { error: { message: string } | null };
    signedUpload?: {
      data: { token: string; signedUrl: string } | null;
      error: null | { message: string };
    };
    signedUrl?: { data: { signedUrl: string } | null; error: null | { message: string } };
  } = {},
) {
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

  const list = vi.fn(async () => storage.list ?? { data: [], error: null });
  const remove = vi.fn(async () => storage.remove ?? { error: null });
  const createSignedUploadUrl = vi.fn(
    async () =>
      storage.signedUpload ?? { data: { token: "tok", signedUrl: "https://up" }, error: null },
  );
  const createSignedUrl = vi.fn(
    async () => storage.signedUrl ?? { data: { signedUrl: "https://read" }, error: null },
  );

  const storageFrom = vi.fn(() => ({ list, remove, createSignedUploadUrl, createSignedUrl }));
  createServiceClient.mockReturnValue({ from, storage: { from: storageFrom } });
  return { ops, from, list, remove, createSignedUploadUrl, createSignedUrl, storageFrom };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

/* -------------------------------------------------------------------------- */

describe("createBoard", () => {
  it("derives the slug server-side and revalidates the canvas and settings", async () => {
    const { ops, from } = mockSupabase({ data: { id: BOARD }, error: null });

    await expect(createBoard({ title: "Studio PT", colour: "orange" })).resolves.toEqual({
      ok: true,
      id: BOARD,
    });

    expect(from).toHaveBeenCalledWith("boards");
    expect(ops[0]?.insert).toEqual({
      title: "Studio PT",
      slug: "studio-pt",
      colour: "orange",
      // Omitted position means "never placed": the canvas uses the centroid of its members.
      position: null,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
  });

  it("stores the viewport centre when one is given", async () => {
    const { ops } = mockSupabase({ data: { id: BOARD }, error: null });

    await createBoard({ title: "Studio", position: { x: 120, y: -40 } });

    expect(ops[0]?.insert).toMatchObject({ position: { x: 120, y: -40 } });
  });

  it("retries the slug with a numeric suffix on a unique violation", async () => {
    const { ops } = mockSupabase([
      { data: null, error: UNIQUE_VIOLATION },
      { data: { id: BOARD }, error: null },
    ]);

    await expect(createBoard({ title: "Studio" })).resolves.toEqual({ ok: true, id: BOARD });
    expect(ops[0]?.insert).toMatchObject({ slug: "studio" });
    expect(ops[1]?.insert).toMatchObject({ slug: "studio-2" });
  });

  it("rejects an empty title without touching the database", async () => {
    const { from } = mockSupabase({ data: null, error: null });

    const result = await createBoard({ title: "   " });

    expect(result.ok).toBe(false);
    expect(from).not.toHaveBeenCalled();
  });

  it("refuses a session that is not the admin", async () => {
    getAdminUser.mockResolvedValue(null);
    mockSupabase({ data: null, error: null });

    const result = await createBoard({ title: "Studio" });

    expect(result).toMatchObject({ ok: false, error: { code: "unauthorized" } });
  });
});

describe("updateBoard", () => {
  it("writes only the fields given and never the slug", async () => {
    const { ops } = mockSupabase({ data: [{ id: BOARD }], error: null });

    await expect(updateBoard(BOARD, { title: "Studio PT" })).resolves.toEqual({ ok: true });

    expect(ops[0]?.update).toEqual({ title: "Studio PT" });
    expect(ops[0]?.eq).toEqual([["id", BOARD]]);
  });

  it("reports a duplicate title as a validation failure, not an internal error", async () => {
    mockSupabase({ data: null, error: UNIQUE_VIOLATION });

    await expect(updateBoard(BOARD, { title: "Studio" })).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
  });

  it("is not_found when the row does not exist", async () => {
    mockSupabase({ data: [], error: null });

    await expect(updateBoard(BOARD, { colour: "muted" })).resolves.toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });

  it("refuses an empty patch", async () => {
    const { from } = mockSupabase({ data: [{ id: BOARD }], error: null });

    await expect(updateBoard(BOARD, {})).resolves.toMatchObject({ ok: false });
    expect(from).not.toHaveBeenCalled();
  });
});

describe("deleteBoard", () => {
  it("removes the image objects before the row", async () => {
    mockSupabase([
      { data: { image_path: `boards/${BOARD}/image.webp`, image_thumb_path: null }, error: null },
      { data: [{ id: BOARD }], error: null },
    ]);
    const { remove, storageFrom } = mockService({ data: null, error: null });

    await expect(deleteBoard(BOARD)).resolves.toEqual({ ok: true });

    expect(storageFrom).toHaveBeenCalledWith("project-covers");
    expect(remove).toHaveBeenCalledWith([`boards/${BOARD}/image.webp`]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("never reaches for storage when the board has no image", async () => {
    mockSupabase([
      { data: { image_path: null, image_thumb_path: null }, error: null },
      { data: [{ id: BOARD }], error: null },
    ]);
    const { remove } = mockService({ data: null, error: null });

    await expect(deleteBoard(BOARD)).resolves.toEqual({ ok: true });
    expect(remove).not.toHaveBeenCalled();
  });

  it("is not_found for an unknown board", async () => {
    mockSupabase({ data: null, error: null });

    await expect(deleteBoard(BOARD)).resolves.toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });
});

describe("updateBoardPosition", () => {
  it("writes both coordinates as one jsonb value and revalidates only the canvas", async () => {
    const { ops } = mockSupabase({ data: [{ id: BOARD }], error: null });

    await expect(updateBoardPosition(BOARD, { x: 12.5, y: -40 })).resolves.toEqual({ ok: true });

    expect(ops[0]?.update).toEqual({ position: { x: 12.5, y: -40 } });
    expect(revalidatePath).toHaveBeenCalledWith("/");
    expect(revalidatePath).not.toHaveBeenCalledWith("/settings");
  });

  it("rejects a non-finite coordinate", async () => {
    const { from } = mockSupabase({ data: [{ id: BOARD }], error: null });

    await expect(updateBoardPosition(BOARD, { x: Number.NaN, y: 0 })).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    expect(from).not.toHaveBeenCalled();
  });
});

describe("setBoardProjects", () => {
  it("diffs: inserts only the new members and deletes only the departed ones", async () => {
    const { ops } = mockSupabase([
      { data: [{ project_id: PROJECT_A }], error: null },
      { data: null, error: null },
    ]);

    await expect(setBoardProjects(BOARD, [PROJECT_B])).resolves.toEqual({ ok: true });

    expect(ops[0]?.table).toBe("board_projects");
    expect(ops[1]?.insert).toEqual([{ board_id: BOARD, project_id: PROJECT_B }]);
    expect(ops[2]?.delete).toBe(true);
    expect(ops[2]?.in).toEqual(["project_id", [PROJECT_A]]);
  });

  it("writes nothing — and revalidates nothing — when the set is unchanged", async () => {
    const { ops } = mockSupabase({ data: [{ project_id: PROJECT_A }], error: null });

    await expect(setBoardProjects(BOARD, [PROJECT_A])).resolves.toEqual({ ok: true });

    expect(ops).toHaveLength(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

/**
 * The canvas gesture: one wire, one membership. Additive rather than a whole-set write,
 * and idempotent at both ends, because a drag can be repeated and a Realtime echo can arrive
 * before the user lets go.
 */
describe("addProjectToBoard", () => {
  it("inserts exactly the one pair and revalidates", async () => {
    const { ops } = mockSupabase({ data: null, error: null });

    await expect(addProjectToBoard(BOARD, PROJECT_A)).resolves.toEqual({ ok: true });

    expect(ops).toHaveLength(1);
    expect(ops[0]?.table).toBe("board_projects");
    expect(ops[0]?.insert).toEqual({ board_id: BOARD, project_id: PROJECT_A });
    expect(revalidatePath).toHaveBeenCalled();
  });

  it("treats an existing membership as success — the state asked for is the state on disk", async () => {
    mockSupabase({ data: null, error: UNIQUE_VIOLATION });

    await expect(addProjectToBoard(BOARD, PROJECT_A)).resolves.toEqual({ ok: true });
  });

  it("reports a missing board or project rather than a raw foreign-key error", async () => {
    mockSupabase({ data: null, error: { code: "23503", message: "violates foreign key" } });

    const result = await addProjectToBoard(BOARD, PROJECT_A);
    expect(result).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("refuses an id that is not a uuid before touching the database", async () => {
    const { from } = mockSupabase({ data: null, error: null });

    const result = await addProjectToBoard(BOARD, "not-a-uuid");
    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(from).not.toHaveBeenCalled();
  });

  it("refuses a caller with no admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    const { from } = mockSupabase({ data: null, error: null });

    const result = await addProjectToBoard(BOARD, PROJECT_A);
    expect(result).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(from).not.toHaveBeenCalled();
  });
});

describe("removeProjectFromBoard", () => {
  it("deletes the one pair, matched on both columns", async () => {
    const { ops } = mockSupabase({ data: [{ project_id: PROJECT_A }], error: null });

    await expect(removeProjectFromBoard(BOARD, PROJECT_A)).resolves.toEqual({ ok: true });

    expect(ops[0]?.delete).toBe(true);
    expect(ops[0]?.eq).toEqual([
      ["board_id", BOARD],
      ["project_id", PROJECT_A],
    ]);
    expect(revalidatePath).toHaveBeenCalled();
  });

  it("succeeds — and revalidates nothing — when the link was already gone", async () => {
    mockSupabase({ data: [], error: null });

    await expect(removeProjectFromBoard(BOARD, PROJECT_A)).resolves.toEqual({ ok: true });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("surfaces a real database failure so the edge can come back on screen", async () => {
    mockSupabase({ data: null, error: { message: "connection reset" } });

    const result = await removeProjectFromBoard(BOARD, PROJECT_A);
    expect(result).toMatchObject({ ok: false, error: { code: "internal_error" } });
  });

  it("refuses a caller with no admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    const { from } = mockSupabase({ data: [], error: null });

    const result = await removeProjectFromBoard(BOARD, PROJECT_A);
    expect(result).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(from).not.toHaveBeenCalled();
  });
});

describe("setProjectBoards", () => {
  it("diffs the same membership table from the project's side", async () => {
    const { ops } = mockSupabase([
      { data: [], error: null },
      { data: null, error: null },
    ]);

    await expect(setProjectBoards(PROJECT_A, [BOARD])).resolves.toEqual({ ok: true });

    expect(ops[0]?.eq).toEqual([["project_id", PROJECT_A]]);
    expect(ops[1]?.insert).toEqual([{ board_id: BOARD, project_id: PROJECT_A }]);
  });

  it("refuses a non-uuid board id", async () => {
    const { from } = mockSupabase({ data: [], error: null });

    await expect(setProjectBoards(PROJECT_A, ["not-a-uuid"])).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    expect(from).not.toHaveBeenCalled();
  });
});

describe("createBoardImageUploadUrls", () => {
  it("mints two upsert tokens under boards/<id>/ in the covers bucket", async () => {
    const { createSignedUploadUrl, storageFrom } = mockService({
      data: { id: BOARD },
      error: null,
    });

    const result = await createBoardImageUploadUrls(BOARD);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(storageFrom).toHaveBeenCalledWith("project-covers");
    expect(result.targets.full.path).toBe(`boards/${BOARD}/image.webp`);
    expect(result.targets.thumb.path).toBe(`boards/${BOARD}/image.thumb.webp`);
    expect(createSignedUploadUrl).toHaveBeenCalledWith(expect.any(String), { upsert: true });
  });

  it("refuses an unknown board rather than leaving orphan bytes in the bucket", async () => {
    const { createSignedUploadUrl } = mockService({ data: null, error: null });

    await expect(createBoardImageUploadUrls(BOARD)).resolves.toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("reports a signing failure as the file storage's, not the database's", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mockService(
      { data: { id: BOARD }, error: null },
      { signedUpload: { data: null, error: { message: "signing service unavailable" } } },
    );

    const result = await createBoardImageUploadUrls(BOARD);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toBe(
        "O armazenamento de ficheiros não aceitou a operação. Tenta novamente daqui a pouco.",
      );
      expect(result.error.message).not.toMatch(/base de dados/);
    }
    log.mockRestore();
  });
});

describe("commitBoardImage", () => {
  const input = {
    path: `boards/${BOARD}/image.webp`,
    thumbPath: `boards/${BOARD}/image.thumb.webp`,
    width: 1600,
    height: 900,
  };

  it("commits and hands back a freshly signed thumb URL", async () => {
    const { ops, createSignedUrl } = mockService([{ data: [{ id: BOARD }], error: null }], {
      list: { data: [{ name: "image.webp" }, { name: "image.thumb.webp" }], error: null },
    });

    await expect(commitBoardImage(BOARD, input)).resolves.toEqual({
      ok: true,
      thumbUrl: "https://read",
    });

    expect(ops[0]?.update).toEqual({
      image_path: input.path,
      image_thumb_path: input.thumbPath,
    });
    expect(createSignedUrl).toHaveBeenCalledWith(input.thumbPath, 3600);
  });

  it("refuses a path outside this board's prefix", async () => {
    const { from } = mockService({ data: [{ id: BOARD }], error: null });

    await expect(
      commitBoardImage(BOARD, { ...input, path: "projects/other/cover.webp" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(from).not.toHaveBeenCalled();
  });

  it("refuses to point the row at bytes that never arrived", async () => {
    mockService([{ data: [{ id: BOARD }], error: null }], {
      list: { data: [{ name: "image.webp" }], error: null },
    });

    await expect(commitBoardImage(BOARD, input)).resolves.toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });
});

describe("removeBoardImage", () => {
  it("deletes the bytes first, then clears both columns", async () => {
    const { ops, remove } = mockService([
      {
        data: {
          image_path: `boards/${BOARD}/image.webp`,
          image_thumb_path: `boards/${BOARD}/image.thumb.webp`,
        },
        error: null,
      },
      { data: [{ id: BOARD }], error: null },
    ]);

    await expect(removeBoardImage(BOARD)).resolves.toEqual({ ok: true });

    expect(remove).toHaveBeenCalledWith([
      `boards/${BOARD}/image.webp`,
      `boards/${BOARD}/image.thumb.webp`,
    ]);
    expect(ops[1]?.update).toEqual({ image_path: null, image_thumb_path: null });
  });

  it("names the file storage when removing the bytes fails, and keeps the columns", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { ops } = mockService(
      [
        {
          data: {
            image_path: `boards/${BOARD}/image.webp`,
            image_thumb_path: `boards/${BOARD}/image.thumb.webp`,
          },
          error: null,
        },
      ],
      { remove: { error: { message: "bucket offline" } } },
    );

    await expect(removeBoardImage(BOARD)).resolves.toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message:
          "O armazenamento de ficheiros não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
    expect(ops.some((op) => op.update !== undefined)).toBe(false);
    expect(log).toHaveBeenCalledWith("torrelume storage: bucket offline");
    log.mockRestore();
  });
});

describe("signedBoardImageUrl", () => {
  it("signs the stored thumb", async () => {
    mockService({ data: { image_thumb_path: `boards/${BOARD}/image.thumb.webp` }, error: null });

    await expect(signedBoardImageUrl(BOARD)).resolves.toEqual({
      ok: true,
      thumbUrl: "https://read",
    });
  });

  it("answers null — not an error — when the board has no image", async () => {
    mockService({ data: { image_thumb_path: null }, error: null });

    await expect(signedBoardImageUrl(BOARD)).resolves.toEqual({ ok: true, thumbUrl: null });
  });

  it("refuses a session that is not the admin", async () => {
    getAdminUser.mockResolvedValue(null);

    await expect(signedBoardImageUrl(BOARD)).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
  });
});

/* -------------------------------------------------------------------------- */
/* UpdateBoardLink                                                            */
/* -------------------------------------------------------------------------- */

describe("updateBoardLink", () => {
  it("edits the one spoke, addressed by both halves of the composite key", async () => {
    const { ops } = mockSupabase({ data: [{ project_id: PROJECT_A }], error: null });

    await expect(
      updateBoardLink(BOARD, PROJECT_A, { label: "agrupa", style: { dash: "dotted" } }),
    ).resolves.toEqual({ ok: true });

    expect(ops).toHaveLength(1);
    expect(ops[0]?.table).toBe("board_projects");
    expect(ops[0]?.update).toEqual({ label: "agrupa", style: { dash: "dotted" } });
    expect(ops[0]?.eq).toEqual([
      ["board_id", BOARD],
      ["project_id", PROJECT_A],
    ]);
    expect(revalidatePath).toHaveBeenCalled();
  });

  it("writes only what the patch names, and stores empty text as null", async () => {
    const { ops } = mockSupabase({ data: [{ project_id: PROJECT_A }], error: null });

    await updateBoardLink(BOARD, PROJECT_A, { label: "  " });

    expect(ops[0]?.update).toEqual({ label: null });
  });

  it("reports a membership that is no longer there — an edit is not idempotent", async () => {
    mockSupabase({ data: [], error: null });

    const result = await updateBoardLink(BOARD, PROJECT_A, { label: "agrupa" });

    expect(result).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("refuses an unauthenticated caller before touching the database", async () => {
    getAdminUser.mockResolvedValue(null);
    const { from } = mockSupabase({ data: [{ project_id: PROJECT_A }], error: null });

    const result = await updateBoardLink(BOARD, PROJECT_A, { label: "agrupa" });

    expect(result).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(from).not.toHaveBeenCalled();
  });

  it("rejects a bad id, an off-palette style and an empty patch", async () => {
    const { from } = mockSupabase({ data: [{ project_id: PROJECT_A }], error: null });

    for (const call of [
      updateBoardLink("nope", PROJECT_A, { label: "x" }),
      // @ts-expect-error — the browser is untrusted input; the schema is the guard.
      updateBoardLink(BOARD, PROJECT_A, { style: { width: 9 } }),
      updateBoardLink(BOARD, PROJECT_A, {}),
    ]) {
      await expect(call).resolves.toMatchObject({
        ok: false,
        error: { code: "validation_failed" },
      });
    }

    expect(from).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/* Per-node paint (docs/01 §9.11)                                             */
/* -------------------------------------------------------------------------- */

describe("updateBoardNodeStyle", () => {
  it("writes only the columns the patch names, and revalidates the canvas", async () => {
    const { ops, from } = mockSupabase({ data: [{ id: BOARD }], error: null });

    await expect(updateBoardNodeStyle(BOARD, { status: "paused" })).resolves.toEqual({ ok: true });

    expect(from).toHaveBeenCalledWith("boards");
    expect(ops[0]?.update).toEqual({ status: "paused" });
    expect(ops[0]?.eq).toEqual([["id", BOARD]]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  // A card's two sides travel together on a drag, and `null` on both is how the dialog's
  // "Repor tamanho automático" returns the card to 240×140.
  it("writes both sides, and writes them as null to reset the card", async () => {
    const { ops } = mockSupabase({ data: [{ id: BOARD }], error: null });

    await updateBoardNodeStyle(BOARD, { node_width: 420.4, node_height: 260.6 });
    expect(ops[0]?.update).toEqual({ node_width: 420, node_height: 261 });

    await updateBoardNodeStyle(BOARD, { node_width: null, node_height: null });
    expect(ops[1]?.update).toEqual({ node_width: null, node_height: null });
  });

  it("rounds the image opacity to the column's two decimals", async () => {
    const { ops } = mockSupabase({ data: [{ id: BOARD }], error: null });

    await updateBoardNodeStyle(BOARD, { image_opacity: 0.6789 });
    expect(ops[0]?.update).toEqual({ image_opacity: 0.68 });
  });

  it("rejects anything the SQL check constraints would refuse", async () => {
    mockSupabase({ data: [{ id: BOARD }], error: null });

    for (const patch of [
      { node_width: 159 },
      { node_width: 801 },
      { node_height: 99 },
      { node_height: 601 },
      { image_opacity: 0.09 },
      { image_opacity: 1.01 },
    ] as const) {
      const result = await updateBoardNodeStyle(BOARD, patch);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("validation_failed");
    }

    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses a status outside active|paused, and refuses an empty patch", async () => {
    mockSupabase({ data: [{ id: BOARD }], error: null });

    const archived = await updateBoardNodeStyle(BOARD, {
      status: "archived",
    } as unknown as { status: "active" });
    expect(archived.ok).toBe(false);

    const empty = await updateBoardNodeStyle(BOARD, {});
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe("validation_failed");
  });

  it("refuses an unauthenticated caller before touching the database", async () => {
    getAdminUser.mockResolvedValue(null);

    await expect(updateBoardNodeStyle(BOARD, { status: "paused" })).resolves.toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("reports a row RLS hid as not_found and a driver failure as internal_error", async () => {
    mockSupabase({ data: [], error: null });
    await expect(updateBoardNodeStyle(BOARD, { status: "active" })).resolves.toEqual({
      ok: false,
      error: { code: "not_found", message: "Quadro não encontrado." },
    });

    mockSupabase({ data: null, error: { message: "connection reset" } });
    await expect(updateBoardNodeStyle(BOARD, { status: "active" })).resolves.toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
  });
});
