import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createServiceClient = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const { commitProjectCover, createCoverUploadUrls, removeProjectCover, signedCoverUrl } =
  await import("./covers");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const PROJECT = "11111111-1111-4111-8111-111111111111";
const DIR = `projects/${PROJECT}`;
const FULL = `${DIR}/cover.webp`;
const THUMB = `${DIR}/cover.thumb.webp`;

type Result = { data: unknown; error: { message: string } | null };

/**
 * Chainable stand-in for the service client, in the same spirit as `projects.test.ts`:
 * `results` is the queue every terminal PostgREST call (`maybeSingle()` or an `await`) drains,
 * and `storage` is a flat set of spies because the storage API is not chainable.
 */
function mockService() {
  const results: Result[] = [];
  const calls = {
    table: [] as string[],
    select: [] as unknown[],
    update: [] as unknown[],
    eq: [] as unknown[],
  };
  const next = (): Result => results.shift() ?? { data: null, error: null };

  const builder: Record<string, unknown> = {
    select: (columns: unknown) => (calls.select.push(columns), builder),
    update: (values: unknown) => (calls.update.push(values), builder),
    eq: (column: string, value: unknown) => (calls.eq.push([column, value]), builder),
    maybeSingle: () => Promise.resolve(next()),
    then: (resolve: (value: Result) => unknown) => Promise.resolve(next()).then(resolve),
  };

  const from = vi.fn((table: string) => {
    calls.table.push(table);
    return builder;
  });

  const storage = {
    createSignedUploadUrl: vi.fn(async (path: string) => ({
      data: { path, token: `token:${path}`, signedUrl: `https://storage.test/${path}` },
      error: null,
    })),
    list: vi.fn(async () => ({
      data: [{ name: "cover.webp" }, { name: "cover.thumb.webp" }],
      error: null,
    })),
    remove: vi.fn(async (): Promise<{ data: unknown; error: { message: string } | null }> => ({
      data: [],
      error: null,
    })),
    // `project-covers` is private again (`20260916000020_covers_private.sql`), so every read is
    // a service-role signature with a TTL.
    createSignedUrl: vi.fn(
      async (
        path: string,
        expiresIn: number,
      ): Promise<{ data: { signedUrl: string } | null; error: { message: string } | null }> => ({
        data: { signedUrl: `https://storage.test/sign/${path}?exp=${expiresIn}` },
        error: null,
      }),
    ),
  };
  const storageFrom = vi.fn(() => storage);

  createServiceClient.mockReturnValue({ from, storage: { from: storageFrom } });
  return { results, calls, from, storage, storageFrom };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

describe("createCoverUploadUrls", () => {
  it("mints one upsert URL per deterministic path in the covers bucket", async () => {
    const { results, storage, storageFrom } = mockService();
    results.push({ data: { id: PROJECT }, error: null });

    const result = await createCoverUploadUrls(PROJECT);

    expect(result).toEqual({
      ok: true,
      targets: {
        full: {
          bucket: "project-covers",
          path: FULL,
          token: `token:${FULL}`,
          signedUrl: `https://storage.test/${FULL}`,
        },
        thumb: {
          bucket: "project-covers",
          path: THUMB,
          token: `token:${THUMB}`,
          signedUrl: `https://storage.test/${THUMB}`,
        },
      },
    });
    expect(storageFrom).toHaveBeenCalledWith("project-covers");
    expect(storage.createSignedUploadUrl).toHaveBeenCalledWith(FULL, { upsert: true });
    expect(storage.createSignedUploadUrl).toHaveBeenCalledWith(THUMB, { upsert: true });
  });

  it("follows the fallback mime type into the object extension", async () => {
    const { results, storage } = mockService();
    results.push({ data: { id: PROJECT }, error: null });

    await createCoverUploadUrls(PROJECT, { full: "image/jpeg", thumb: "image/webp" });

    expect(storage.createSignedUploadUrl).toHaveBeenCalledWith(`${DIR}/cover.jpg`, {
      upsert: true,
    });
  });

  it("refuses an unauthenticated caller before creating a service client", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await createCoverUploadUrls(PROJECT);

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("rejects a bad id or a non-image type, and an unknown project", async () => {
    mockService();
    const badId = await createCoverUploadUrls("not-a-uuid");
    expect(badId).toMatchObject({ ok: false, error: { code: "validation_failed" } });

    const { results, storage } = mockService();
    results.push({ data: { id: PROJECT }, error: null });
    const badType = await createCoverUploadUrls(PROJECT, { full: "application/zip" });
    expect(badType).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();

    const missing = mockService();
    missing.results.push({ data: null, error: null });
    const unknown = await createCoverUploadUrls(PROJECT);
    expect(unknown).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(missing.storage.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("reports a signing failure as a file-storage refusal, not a database one", async () => {
    const { results, storage } = mockService();
    results.push({ data: { id: PROJECT }, error: null });
    storage.createSignedUploadUrl.mockResolvedValueOnce({
      data: null as never,
      error: { message: "signing service unavailable" } as never,
    });

    const result = await createCoverUploadUrls(PROJECT);

    expect(result).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message:
          "O armazenamento de ficheiros não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
  });
});

describe("commitProjectCover", () => {
  const input = { path: FULL, thumbPath: THUMB, width: 1600, height: 900 };

  it("verifies the objects landed, then writes both columns and revalidates", async () => {
    const { results, calls, storage } = mockService();
    results.push({ data: [{ id: PROJECT }], error: null });

    await expect(commitProjectCover(PROJECT, input)).resolves.toEqual({
      ok: true,
      thumbUrl: `https://storage.test/sign/${THUMB}?exp=3600`,
    });

    expect(storage.createSignedUrl).toHaveBeenCalledWith(THUMB, 3600);
    expect(storage.list).toHaveBeenCalledWith(DIR, { limit: 100 });
    expect(calls.update).toEqual([{ cover_path: FULL, cover_thumb_path: THUMB }]);
    expect(calls.eq).toContainEqual(["id", PROJECT]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("never writes a path outside the project's own prefix", async () => {
    const { storage } = mockService();

    const result = await commitProjectCover(PROJECT, {
      ...input,
      path: "projects/22222222-2222-4222-8222-222222222222/cover.webp",
    });

    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(storage.list).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("reports a missing object rather than pointing the row at a 404", async () => {
    const { storage } = mockService();
    storage.list.mockResolvedValue({ data: [{ name: "cover.webp" }], error: null });

    const result = await commitProjectCover(PROJECT, input);

    expect(result).toEqual({
      ok: false,
      error: { code: "not_found", message: "A imagem não chegou ao armazenamento." },
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("rejects impossible dimensions and an unauthenticated caller", async () => {
    mockService();
    const bad = await commitProjectCover(PROJECT, { ...input, width: 0 });
    expect(bad).toMatchObject({ ok: false, error: { code: "validation_failed" } });

    getAdminUser.mockResolvedValue(null);
    const anon = await commitProjectCover(PROJECT, input);
    expect(anon).toMatchObject({ ok: false, error: { code: "unauthorized" } });
  });
});

describe("removeProjectCover", () => {
  it("deletes both objects before nulling the columns", async () => {
    const { results, calls, storage } = mockService();
    results.push({ data: { cover_path: FULL, cover_thumb_path: THUMB }, error: null });
    results.push({ data: [{ id: PROJECT }], error: null });

    await expect(removeProjectCover(PROJECT)).resolves.toEqual({ ok: true });

    expect(storage.remove).toHaveBeenCalledWith([FULL, THUMB]);
    expect(calls.update).toEqual([{ cover_path: null, cover_thumb_path: null }]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("skips the storage call when the project never had a cover", async () => {
    const { results, storage } = mockService();
    results.push({ data: { cover_path: null, cover_thumb_path: null }, error: null });
    results.push({ data: [{ id: PROJECT }], error: null });

    await expect(removeProjectCover(PROJECT)).resolves.toEqual({ ok: true });
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it("surfaces a storage failure and leaves the columns alone", async () => {
    const { results, calls, storage } = mockService();
    results.push({ data: { cover_path: FULL, cover_thumb_path: THUMB }, error: null });
    storage.remove.mockResolvedValue({ data: [], error: { message: "bucket offline" } });

    const result = await removeProjectCover(PROJECT);

    // A storage outage names the file storage, not the database.
    expect(result).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message:
          "O armazenamento de ficheiros não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
    expect(calls.update).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Signed reads — the whole point of `20260916000020_covers_private.sql`      */
/* -------------------------------------------------------------------------- */

describe("commitProjectCover — signed thumb", () => {
  const input = { path: FULL, thumbPath: THUMB, width: 1600, height: 900 };

  it("still commits when signing fails; the preview just degrades to none", async () => {
    const { results, calls, storage } = mockService();
    results.push({ data: [{ id: PROJECT }], error: null });
    storage.createSignedUrl.mockResolvedValue({ data: null, error: { message: "no signer" } });

    await expect(commitProjectCover(PROJECT, input)).resolves.toEqual({
      ok: true,
      thumbUrl: null,
    });
    expect(calls.update).toEqual([{ cover_path: FULL, cover_thumb_path: THUMB }]);
  });
});

describe("signedCoverUrl", () => {
  it("signs the row's thumb for an hour", async () => {
    const { results, storage, storageFrom } = mockService();
    results.push({ data: { cover_thumb_path: THUMB }, error: null });

    await expect(signedCoverUrl(PROJECT)).resolves.toEqual({
      ok: true,
      thumbUrl: `https://storage.test/sign/${THUMB}?exp=3600`,
    });
    expect(storageFrom).toHaveBeenCalledWith("project-covers");
    expect(storage.createSignedUrl).toHaveBeenCalledWith(THUMB, 3600);
  });

  it("answers null — not an error — for a project with no cover", async () => {
    const { results, storage } = mockService();
    results.push({ data: { cover_thumb_path: null }, error: null });

    await expect(signedCoverUrl(PROJECT)).resolves.toEqual({ ok: true, thumbUrl: null });
    expect(storage.createSignedUrl).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller, a bad id and an unknown project", async () => {
    getAdminUser.mockResolvedValue(null);
    await expect(signedCoverUrl(PROJECT)).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
    expect(createServiceClient).not.toHaveBeenCalled();

    getAdminUser.mockResolvedValue(ADMIN);
    mockService();
    await expect(signedCoverUrl("not-a-uuid")).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });

    const missing = mockService();
    missing.results.push({ data: null, error: null });
    await expect(signedCoverUrl(PROJECT)).resolves.toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });
});
