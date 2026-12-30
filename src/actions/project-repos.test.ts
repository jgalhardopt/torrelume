/**
 * `project_repos` actions (ADR-0017, docs/01 §9.13). The same cookie-backed
 * client stand-in as `links.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson: getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const { addProjectRepo, deleteProjectRepo, listProjectRepos } = await import("./project-repos");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const PROJECT = "11111111-1111-4111-8111-111111111111";
const REPO = "44444444-4444-4444-8444-444444444444";

type Result = { data: unknown; error: { message: string } | null };

function mockDb() {
  const results: Result[] = [];
  const calls = {
    table: [] as string[],
    insert: [] as unknown[],
    eq: [] as unknown[],
    delete: 0,
  };
  const next = (): Result => results.shift() ?? { data: null, error: null };

  const builder: Record<string, unknown> = {
    select: () => builder,
    insert: (values: unknown) => (calls.insert.push(values), builder),
    update: () => builder,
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

describe("listProjectRepos", () => {
  it("returns the project's repos", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [{ id: REPO }], error: null });

    expect(await listProjectRepos(PROJECT)).toEqual({ ok: true, repos: [{ id: REPO }] });
    expect(calls.eq).toContainEqual(["project_id", PROJECT]);
  });

  it("rejects a non-uuid and an unauthenticated caller", async () => {
    mockDb();
    expect((await listProjectRepos("nope")).ok).toBe(false);

    getAdminUser.mockResolvedValue(null);
    expect(await listProjectRepos(PROJECT)).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
  });
});

describe("addProjectRepo", () => {
  it("normalises the URL and uses ordinal 1 for the first repo", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [], error: null });
    results.push({ data: { id: REPO }, error: null });

    const result = await addProjectRepo(PROJECT, {
      url: "https://github.com/example-owner/studio-app.git/",
    });

    expect(result).toEqual({ ok: true, id: REPO });
    expect(calls.insert[0]).toMatchObject({
      project_id: PROJECT,
      repo_url: "https://github.com/example-owner/studio-app",
      repo_name: "example-owner/studio-app",
      ordinal: 1,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("uses ordinal 2 when the primary is taken", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [{ ordinal: 1, repo_name: "a/b" }], error: null });
    results.push({ data: { id: REPO }, error: null });

    await addProjectRepo(PROJECT, { url: "https://github.com/example-owner/studio-app" });

    expect(calls.insert[0]).toMatchObject({ ordinal: 2 });
  });

  it("refuses a third repo before any write", async () => {
    const { results, calls } = mockDb();
    results.push({
      data: [
        { ordinal: 1, repo_name: "a/b" },
        { ordinal: 2, repo_name: "c/d" },
      ],
      error: null,
    });

    const result = await addProjectRepo(PROJECT, { url: "https://github.com/e/f" });

    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(calls.insert).toHaveLength(0);
  });

  it("refuses a duplicate repo", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [{ ordinal: 1, repo_name: "a/b" }], error: null });

    const result = await addProjectRepo(PROJECT, { url: "https://github.com/a/b" });

    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(calls.insert).toHaveLength(0);
  });

  it("refuses a non-repo URL before any write", async () => {
    const { calls } = mockDb();

    expect(await addProjectRepo(PROJECT, { url: "https://github.com/onlyowner" })).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    expect(await addProjectRepo(PROJECT, { url: "https://gitlab.com/a/b" })).toMatchObject({
      ok: false,
    });
    expect(calls.insert).toHaveLength(0);
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);
    expect((await addProjectRepo(PROJECT, { url: "https://github.com/a/b" })).ok).toBe(false);
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("deleteProjectRepo", () => {
  it("deletes and revalidates", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [{ id: REPO }], error: null });

    expect(await deleteProjectRepo(REPO)).toEqual({ ok: true });
    expect(calls.delete).toBe(1);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("reports a missing repo", async () => {
    const { results } = mockDb();
    results.push({ data: [], error: null });
    expect(await deleteProjectRepo(REPO)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });
});
