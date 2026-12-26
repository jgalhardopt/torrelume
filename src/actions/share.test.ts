import { beforeEach, describe, expect, it, vi } from "vitest";

import { hashShareToken } from "@/lib/crypto/hash";
import { shareTokenSchema } from "@/lib/contracts/share";

const getAdminUser = vi.fn();
const createClient = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));

const { createShareLink, listShareLinks, revokeShareLink } = await import("./share");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const LINK_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const TASK_ID = "44444444-4444-4444-8444-444444444444";
const PEPPER = "test-pepper-0123456789";

type Result = { data: unknown; error: { message: string } | null };

/** Same chainable `supabase.from(...)` stand-in as `./settings.test.ts`. */
function mockSupabase(result: Result) {
  const calls: Record<string, unknown> = {};
  const eqCalls: [string, unknown][] = [];
  const builder: Record<string, unknown> = {
    insert: (values: unknown) => ((calls.insert = values), builder),
    update: (values: unknown) => ((calls.update = values), builder),
    eq: (column: string, value: unknown) => (eqCalls.push([column, value]), builder),
    is: (column: string, value: unknown) => ((calls.is = [column, value]), builder),
    order: (column: string, options: unknown) => ((calls.order = [column, options]), builder),
    limit: (value: number) => ((calls.limit = value), builder),
    select: (columns?: string) => ((calls.select = columns), builder),
    maybeSingle: () => Promise.resolve(result),
    then: (resolve: (value: Result) => unknown) => Promise.resolve(result).then(resolve),
  };

  const from = vi.fn((table: string) => {
    calls.table = table;
    return builder;
  });

  createClient.mockResolvedValue({ from });
  return { calls, eqCalls, from };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  getAdminUser.mockResolvedValue(ADMIN);
  vi.stubEnv("SHARE_TOKEN_PEPPER", PEPPER);
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.example.com/");
});

describe("createShareLink", () => {
  it("stores only sha256(token || pepper) and returns the plaintext URL once", async () => {
    const { calls, from } = mockSupabase({ data: { id: LINK_ID }, error: null });

    const result = await createShareLink({
      label: "Cliente X",
      scope: "project",
      project_id: PROJECT_ID,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(from).toHaveBeenCalledWith("share_links");
    expect(shareTokenSchema.safeParse(result.token).success).toBe(true);
    // 256 bits of base64url (docs/02 §1.5).
    expect(result.token).toHaveLength(43);
    expect(result.url).toBe(`https://app.example.com/share/${result.token}`);

    const insert = calls.insert as Record<string, unknown>;
    // The stored hash must verify against the returned token exactly the way the guest auth
    // path (src/lib/auth/share-token.ts) re-derives it on every /share request.
    expect(insert.token_hash).toBe(hashShareToken(result.token, PEPPER));
    expect(insert.token_hash).not.toBe(result.token);
    expect(insert.label).toBe("Cliente X");
    expect(insert.scope).toBe("project");
    expect(insert.project_id).toBe(PROJECT_ID);
    expect(insert.task_ids).toBeNull();
    // Contract defaults (docs/02 `createShareLinkInputSchema`).
    expect(insert.can_complete).toBe(true);
  });

  it("mints a different token on every call", async () => {
    mockSupabase({ data: { id: LINK_ID }, error: null });

    const first = await createShareLink({ label: "a", scope: "project", project_id: PROJECT_ID });
    const second = await createShareLink({ label: "b", scope: "project", project_id: PROJECT_ID });

    expect(first.ok && second.ok && first.token !== second.token).toBe(true);
  });

  it("stores a task_list link's ids and drops any project_id", async () => {
    const { calls } = mockSupabase({ data: { id: LINK_ID }, error: null });

    const expiresAt = "2026-12-31T23:00:00.000Z";
    const result = await createShareLink({
      label: "3 tarefas",
      scope: "task_list",
      project_id: PROJECT_ID,
      task_ids: [TASK_ID],
      can_complete: false,
      expires_at: expiresAt,
    });

    expect(result.ok).toBe(true);
    const insert = calls.insert as Record<string, unknown>;
    expect(insert.task_ids).toEqual([TASK_ID]);
    expect(insert.project_id).toBeNull();
    expect(insert.can_complete).toBe(false);
    expect(insert.expires_at).toBe(expiresAt);
  });

  it("rejects a scope with no target, an empty label and a bad task id", async () => {
    mockSupabase({ data: null, error: null });

    const noTarget = await createShareLink({ label: "x", scope: "project" });
    expect(noTarget.ok).toBe(false);
    if (!noTarget.ok) expect(noTarget.error.code).toBe("validation_failed");

    const noLabel = await createShareLink({ label: "", scope: "project", project_id: PROJECT_ID });
    expect(noLabel.ok).toBe(false);

    const badTask = await createShareLink({
      label: "x",
      scope: "task_list",
      task_ids: ["not-a-uuid"],
    });
    expect(badTask.ok).toBe(false);

    const emptyList = await createShareLink({ label: "x", scope: "task_list", task_ids: [] });
    expect(emptyList.ok).toBe(false);

    expect(createClient).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller before touching the database", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await createShareLink({ label: "x", scope: "project", project_id: PROJECT_ID });

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("fails closed when the pepper is missing, so no unverifiable hash is stored", async () => {
    vi.stubEnv("SHARE_TOKEN_PEPPER", "");
    mockSupabase({ data: { id: LINK_ID }, error: null });

    const result = await createShareLink({ label: "x", scope: "project", project_id: PROJECT_ID });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("internal_error");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("passes a database failure through as internal_error", async () => {
    mockSupabase({ data: null, error: { message: "connection reset" } });

    const result = await createShareLink({ label: "x", scope: "project", project_id: PROJECT_ID });

    expect(result).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
  });
});

/* -------------------------------------------------------------------------- */
/* Notes links                                                       */
/* -------------------------------------------------------------------------- */

describe("createShareLink — notes and expiry windows", () => {
  const base = { label: "Hermes", scope: "project" as const, project_id: PROJECT_ID };

  it("defaults can_notes to false and gives a plain link thirty days", async () => {
    vi.useFakeTimers({ now: new Date("2026-09-16T10:00:00.000Z") });
    try {
      const { calls } = mockSupabase({ data: { id: LINK_ID }, error: null });

      await createShareLink(base);

      const insert = calls.insert as Record<string, unknown>;
      expect(insert.can_notes).toBe(false);
      expect(insert.expires_at).toBe("2026-10-16T10:00:00.000Z");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stores no expiry only when the caller asks for none", async () => {
    const { calls } = mockSupabase({ data: { id: LINK_ID }, error: null });

    await createShareLink({ ...base, canNotes: true, neverExpires: true });

    expect((calls.insert as Record<string, unknown>).expires_at).toBeNull();
  });

  it("stores can_notes from the camelCase alias the dialog passes", async () => {
    const { calls } = mockSupabase({ data: { id: LINK_ID }, error: null });

    await createShareLink({ ...base, canNotes: true });

    expect((calls.insert as Record<string, unknown>).can_notes).toBe(true);
  });

  it("gives a notes link the owner's three-hour window when nothing else is said", async () => {
    const { calls } = mockSupabase({ data: { id: LINK_ID }, error: null });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-16T10:00:00.000Z"));

    await createShareLink({ ...base, canNotes: true });

    expect((calls.insert as Record<string, unknown>).expires_at).toBe("2026-09-16T13:00:00.000Z");
    vi.useRealTimers();
  });

  it("honours an explicit expiresInHours preset", async () => {
    const { calls } = mockSupabase({ data: { id: LINK_ID }, error: null });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-16T10:00:00.000Z"));

    await createShareLink({ ...base, canNotes: true, expiresInHours: 24 });

    expect((calls.insert as Record<string, unknown>).expires_at).toBe("2026-09-17T10:00:00.000Z");
    vi.useRealTimers();
  });

  it("lets an explicit expires_at win over the window", async () => {
    const { calls } = mockSupabase({ data: { id: LINK_ID }, error: null });
    const exact = "2026-12-31T23:00:00.000Z";

    await createShareLink({ ...base, canNotes: true, expiresInHours: 24, expires_at: exact });

    expect((calls.insert as Record<string, unknown>).expires_at).toBe(exact);
  });

  it("refuses a window outside 1 hour … 90 days", async () => {
    mockSupabase({ data: { id: LINK_ID }, error: null });

    await expect(createShareLink({ ...base, expiresInHours: 0 })).resolves.toMatchObject({
      ok: false,
      error: expect.objectContaining({ code: "validation_failed" }),
    });
    await expect(createShareLink({ ...base, expiresInHours: 2_161 })).resolves.toMatchObject({
      ok: false,
    });
    await expect(createShareLink({ ...base, expiresInHours: 1.5 })).resolves.toMatchObject({
      ok: false,
    });
  });
});

describe("revokeShareLink", () => {
  it("sets revoked_at on an active link", async () => {
    const { calls, eqCalls, from } = mockSupabase({ data: [{ id: LINK_ID }], error: null });

    const result = await revokeShareLink(LINK_ID);

    expect(result).toEqual({ ok: true });
    expect(from).toHaveBeenCalledWith("share_links");
    expect(eqCalls).toContainEqual(["id", LINK_ID]);
    expect(calls.is).toEqual(["revoked_at", null]);
    const update = calls.update as Record<string, unknown>;
    expect(typeof update.revoked_at).toBe("string");
  });

  it("rejects a malformed id without touching the database", async () => {
    mockSupabase({ data: [], error: null });

    const result = await revokeShareLink("not-a-uuid");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_failed");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await revokeShareLink(LINK_ID);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("reports an already-revoked or missing link as not_found", async () => {
    mockSupabase({ data: [], error: null });

    const result = await revokeShareLink(LINK_ID);

    expect(result).toEqual({
      ok: false,
      error: { code: "not_found", message: "Link não encontrado ou já revogado." },
    });
  });

  it("passes a database failure through as internal_error", async () => {
    mockSupabase({ data: null, error: { message: "connection reset" } });

    const result = await revokeShareLink(LINK_ID);

    expect(result).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
  });
});

describe("listShareLinks", () => {
  const ROW = {
    id: LINK_ID,
    label: "Cliente X",
    scope: "project" as const,
    project_id: PROJECT_ID,
    task_ids: null,
    can_complete: true,
    expires_at: null,
    revoked_at: null,
    uses: 4,
    last_used_at: "2026-09-15T10:00:00.000Z",
    created_at: "2026-09-01T10:00:00.000Z",
  };

  it("returns usage columns newest first and never selects the token hash", async () => {
    const { calls, eqCalls, from } = mockSupabase({ data: [ROW], error: null });

    const result = await listShareLinks({ projectId: PROJECT_ID });

    expect(result).toEqual({ ok: true, links: [ROW] });
    expect(from).toHaveBeenCalledWith("share_links");
    expect(eqCalls).toContainEqual(["project_id", PROJECT_ID]);
    expect(calls.order).toEqual(["created_at", { ascending: false }]);
    const select = calls.select as string;
    expect(select).not.toContain("token_hash");
    for (const column of ["uses", "last_used_at", "expires_at", "revoked_at"]) {
      expect(select).toContain(column);
    }
  });

  it("filters by scope and accepts no filter at all", async () => {
    const { eqCalls } = mockSupabase({ data: [], error: null });

    expect(await listShareLinks({ scope: "task_list" })).toEqual({ ok: true, links: [] });
    expect(eqCalls).toEqual([["scope", "task_list"]]);

    expect(await listShareLinks()).toEqual({ ok: true, links: [] });
  });

  it("rejects a malformed project filter", async () => {
    mockSupabase({ data: [], error: null });

    const result = await listShareLinks({ projectId: "nope" });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_failed");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await listShareLinks({ projectId: PROJECT_ID });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("passes a database failure through as internal_error", async () => {
    mockSupabase({ data: null, error: { message: "connection reset" } });

    const result = await listShareLinks();

    expect(result).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
  });
});
