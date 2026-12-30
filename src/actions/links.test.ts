import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson: getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const {
  addProjectLink,
  deleteProjectLink,
  listProjectLinks,
  refreshGithubMeta,
  reorderProjectLinks,
  updateProjectLink,
} = await import("./links");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const PROJECT = "11111111-1111-4111-8111-111111111111";
const LINK = "44444444-4444-4444-8444-444444444444";
const OTHER = "55555555-5555-4555-8555-555555555555";

type Result = { data: unknown; error: { message: string } | null };

/** Same chainable stand-in as `covers.test.ts`, over the cookie-backed client. */
function mockDb() {
  const results: Result[] = [];
  const calls = {
    table: [] as string[],
    insert: [] as unknown[],
    update: [] as unknown[],
    eq: [] as unknown[],
    delete: 0,
  };
  const next = (): Result => results.shift() ?? { data: null, error: null };

  const builder: Record<string, unknown> = {
    select: () => builder,
    insert: (values: unknown) => (calls.insert.push(values), builder),
    update: (values: unknown) => (calls.update.push(values), builder),
    delete: () => ((calls.delete += 1), builder),
    eq: (column: string, value: unknown) => (calls.eq.push([column, value]), builder),
    order: () => builder,
    limit: () => builder,
    maybeSingle: () => Promise.resolve(next()),
    then: (resolve: (value: Result) => unknown) => Promise.resolve(next()).then(resolve),
  };

  const from = vi.fn((table: string) => {
    calls.table.push(table);
    return builder;
  });

  createClient.mockResolvedValue({ from });
  return { results, calls, from };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("listProjectLinks", () => {
  it("returns the project's links", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [{ id: LINK }], error: null });

    expect(await listProjectLinks(PROJECT)).toEqual({ ok: true, links: [{ id: LINK }] });
    expect(calls.eq).toContainEqual(["project_id", PROJECT]);
  });

  it("rejects a non-uuid and an unauthenticated caller", async () => {
    mockDb();
    expect((await listProjectLinks("nope")).ok).toBe(false);

    getAdminUser.mockResolvedValue(null);
    expect(await listProjectLinks(PROJECT)).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
  });
});

describe("addProjectLink", () => {
  it("detects `github` from the host and appends after the last sort_order", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [{ sort_order: 4 }], error: null });
    results.push({ data: { id: LINK }, error: null });

    const result = await addProjectLink(PROJECT, {
      url: "https://github.com/example-owner/torrelume",
    });

    expect(result).toEqual({ ok: true, id: LINK });
    expect(calls.insert[0]).toMatchObject({
      project_id: PROJECT,
      kind: "github",
      url: "https://github.com/example-owner/torrelume",
      label: null,
      sort_order: 5,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("falls back to `website` for anything else and keeps an explicit kind", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [], error: null });
    results.push({ data: { id: LINK }, error: null });
    await addProjectLink(PROJECT, { url: "https://example.com", label: "Site" });
    expect(calls.insert[0]).toMatchObject({ kind: "website", label: "Site", sort_order: 0 });

    const second = mockDb();
    second.results.push({ data: [], error: null });
    second.results.push({ data: { id: LINK }, error: null });
    await addProjectLink(PROJECT, { url: "https://example.com/docs", kind: "docs" });
    expect(second.calls.insert[0]).toMatchObject({ kind: "docs" });
  });

  it("refuses a non-https URL before any write", async () => {
    const { calls } = mockDb();

    expect(await addProjectLink(PROJECT, { url: "http://example.com" })).toEqual({
      ok: false,
      error: { code: "validation_failed", message: "Só ligações https://." },
    });
    expect(await addProjectLink(PROJECT, { url: "javascript:alert(1)" })).toMatchObject({
      ok: false,
    });
    expect(calls.insert).toHaveLength(0);
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);
    expect((await addProjectLink(PROJECT, { url: "https://example.com" })).ok).toBe(false);
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("updateProjectLink", () => {
  it("patches the label alone", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [{ id: LINK }], error: null });

    expect(await updateProjectLink(LINK, { label: "Repo" })).toEqual({ ok: true });
    expect(calls.update[0]).toEqual({ label: "Repo" });
  });

  it("re-derives the kind and drops stale meta when the URL changes", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [{ id: LINK }], error: null });

    await updateProjectLink(LINK, { url: "https://github.com/a/b" });

    expect(calls.update[0]).toEqual({
      url: "https://github.com/a/b",
      kind: "github",
      meta: {},
    });
  });

  it("leaves the stale meta to the database for another person, who may not write it", async () => {
    getAdminUser.mockResolvedValue({ ...ADMIN, role: "member" });
    const { results, calls } = mockDb();
    results.push({ data: [{ id: LINK }], error: null });
    await updateProjectLink(LINK, { url: "https://github.com/a/b" });
    expect(calls.update[0]).toEqual({ url: "https://github.com/a/b", kind: "github" });
  });

  it("rejects a non-https URL, an empty patch, a missing row and an anonymous caller", async () => {
    const { results } = mockDb();
    expect((await updateProjectLink(LINK, { url: "http://x.pt" })).ok).toBe(false);
    expect((await updateProjectLink(LINK, {})).ok).toBe(false);

    results.push({ data: [], error: null });
    expect(await updateProjectLink(LINK, { label: "x" })).toEqual({
      ok: false,
      error: { code: "not_found", message: "Ligação não encontrada." },
    });

    getAdminUser.mockResolvedValue(null);
    expect((await updateProjectLink(LINK, { label: "x" })).ok).toBe(false);
  });
});

describe("deleteProjectLink", () => {
  it("deletes the row", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [{ id: LINK }], error: null });

    expect(await deleteProjectLink(LINK)).toEqual({ ok: true });
    expect(calls.delete).toBe(1);
    expect(calls.eq).toContainEqual(["id", LINK]);
  });

  it("rejects an invalid id and an unauthenticated caller", async () => {
    mockDb();
    expect((await deleteProjectLink("nope")).ok).toBe(false);

    getAdminUser.mockResolvedValue(null);
    expect((await deleteProjectLink(LINK)).ok).toBe(false);
  });
});

describe("reorderProjectLinks", () => {
  it("is not a success for another person when no link moved", async () => {
    getAdminUser.mockResolvedValue({ ...ADMIN, role: "member" });
    mockDb();
    expect(await reorderProjectLinks(PROJECT, [OTHER, LINK])).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });

  it("writes one scoped update per id, in order", async () => {
    const { calls, results } = mockDb();
    results.push({ data: [{ id: OTHER }], error: null }, { data: [{ id: LINK }], error: null });

    expect(await reorderProjectLinks(PROJECT, [OTHER, LINK])).toEqual({ ok: true });
    expect(calls.update).toEqual([{ sort_order: 0 }, { sort_order: 1 }]);
    // Scoped to the project as well as the id, so a stray id changes nothing.
    expect(calls.eq).toEqual([
      ["id", OTHER],
      ["project_id", PROJECT],
      ["id", LINK],
      ["project_id", PROJECT],
    ]);
  });

  it("rejects an empty list, a duplicate and an unauthenticated caller", async () => {
    mockDb();
    expect((await reorderProjectLinks(PROJECT, [])).ok).toBe(false);
    expect((await reorderProjectLinks(PROJECT, [LINK, LINK])).ok).toBe(false);

    getAdminUser.mockResolvedValue(null);
    expect((await reorderProjectLinks(PROJECT, [LINK])).ok).toBe(false);
  });
});

describe("refreshGithubMeta", () => {
  const githubLink = {
    id: LINK,
    url: "https://github.com/example-owner/torrelume",
    kind: "github",
    meta: {},
  };

  it("caches stars, description, branch and last push", async () => {
    const { results, calls } = mockDb();
    results.push({ data: githubLink, error: null });

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        full_name: "example-owner/torrelume",
        description: "central intelligence",
        stargazers_count: 7,
        default_branch: "main",
        pushed_at: "2026-09-15T10:00:00Z",
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await refreshGithubMeta(LINK);

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.github.com/repos/example-owner/torrelume",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(result).toMatchObject({ ok: true, refreshed: true });
    expect(calls.update[0]).toMatchObject({
      meta: expect.objectContaining({ stars: 7, default_branch: "main" }),
    });
  });

  it("skips the fetch while the cache is younger than an hour", async () => {
    const { results, calls } = mockDb();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    results.push({
      data: { ...githubLink, meta: { fetched_at: new Date().toISOString(), stars: 3 } },
      error: null,
    });

    const result = await refreshGithubMeta(LINK);

    expect(result).toMatchObject({ ok: true, refreshed: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(calls.update).toHaveLength(0);
  });

  it("never throws on a network failure or a GitHub error status", async () => {
    const first = mockDb();
    first.results.push({ data: githubLink, error: null });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    expect(await refreshGithubMeta(LINK)).toMatchObject({ ok: true, refreshed: false });
    expect(first.calls.update).toHaveLength(0);

    const second = mockDb();
    second.results.push({ data: githubLink, error: null });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })),
    );
    expect(await refreshGithubMeta(LINK)).toMatchObject({ ok: true, refreshed: false });
    expect(second.calls.update).toHaveLength(0);
  });

  it("refuses a link that is not a repository, a missing row and an anonymous caller", async () => {
    const { results } = mockDb();
    results.push({ data: { ...githubLink, url: "https://example.com" }, error: null });
    expect(await refreshGithubMeta(LINK)).toEqual({
      ok: false,
      error: { code: "validation_failed", message: "Esta ligação não é um repositório." },
    });

    results.push({ data: null, error: null });
    expect((await refreshGithubMeta(LINK)).ok).toBe(false);

    getAdminUser.mockResolvedValue(null);
    expect((await refreshGithubMeta(LINK)).ok).toBe(false);
  });
});
