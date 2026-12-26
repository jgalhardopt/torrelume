import { beforeEach, describe, expect, it, vi } from "vitest";

import { hashApiKey } from "@/lib/crypto/hash";
import { isApiKeyFormat } from "@/lib/crypto/tokens";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const { createApiKey, revokeApiKey } = await import("./settings");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const KEY_ID = "11111111-1111-4111-8111-111111111111";

type Result = { data: unknown; error: { message: string } | null };

/** Same chainable `supabase.from(...)` stand-in as `src/actions/projects.test.ts`. */
function mockSupabase(result: Result) {
  const calls: Record<string, unknown> = {};
  const builder: Record<string, unknown> = {
    insert: (values: unknown) => ((calls.insert = values), builder),
    update: (values: unknown) => ((calls.update = values), builder),
    eq: (column: string, value: unknown) => ((calls.eq = [column, value]), builder),
    is: (column: string, value: unknown) => ((calls.is = [column, value]), builder),
    select: () => builder,
    maybeSingle: () => Promise.resolve(result),
    then: (resolve: (value: Result) => unknown) => Promise.resolve(result).then(resolve),
  };

  const from = vi.fn((table: string) => {
    calls.table = table;
    return builder;
  });

  createClient.mockResolvedValue({ from });
  return { calls, from };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

describe("createApiKey", () => {
  it("mints a gsk_ key, stores only its hash and prefix, and revalidates /settings", async () => {
    const { calls, from } = mockSupabase({ data: { id: KEY_ID }, error: null });

    const result = await createApiKey("hermes:dev", ["ingest", "agent:read"]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(from).toHaveBeenCalledWith("api_keys");
    expect(isApiKeyFormat(result.key)).toBe(true);
    expect(result.prefix).toBe(result.key.slice(0, 8));

    const insert = calls.insert as Record<string, unknown>;
    expect(insert.name).toBe("hermes:dev");
    expect(insert.scopes).toEqual(["ingest", "agent:read"]);
    expect(insert.key_prefix).toBe(result.prefix);
    // The stored hash must verify against the plaintext key exactly the way the API-key auth
    // path (src/lib/auth/api-keys.ts) re-derives it on every machine request.
    expect(insert.key_hash).toBe(hashApiKey(result.key));

    expect(revalidatePath).toHaveBeenCalledWith("/settings");
  });

  it("a global key is written on Alex's cookie session (the 081 trigger audits it as Alex), never with a mandate", async () => {
    const { calls } = mockSupabase({ data: { id: KEY_ID }, error: null });

    const result = await createApiKey("hermes:dev", ["agent:read"]);

    expect(result.ok).toBe(true);
    expect(createClient).toHaveBeenCalledTimes(1);
    const insert = calls.insert as Record<string, unknown>;
    // mandate_id absent = a global key: the AFTER INSERT trigger writes api_key.global_create, with
    // actor owner because is_admin() holds on this session (supabase/tests/099-global-keys.test.sql §5).
    expect(insert).not.toHaveProperty("mandate_id");
    expect(Object.keys(insert).sort()).toEqual(["key_hash", "key_prefix", "name", "scopes"]);
  });

  it("rejects an empty name and an unknown scope without touching the database", async () => {
    mockSupabase({ data: null, error: null });

    const badName = await createApiKey("   ", ["ingest"]);
    expect(badName.ok).toBe(false);
    if (!badName.ok) expect(badName.error.code).toBe("validation_failed");

    const badScope = await createApiKey("make", ["not-a-real-scope"]);
    expect(badScope.ok).toBe(false);
    if (!badScope.ok) expect(badScope.error.code).toBe("validation_failed");

    const noScopes = await createApiKey("make", []);
    expect(noScopes.ok).toBe(false);

    expect(createClient).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller before touching the database", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await createApiKey("make", ["ingest"]);

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("passes a database failure through as internal_error", async () => {
    mockSupabase({ data: null, error: { message: "connection reset" } });

    const result = await createApiKey("make", ["ingest"]);

    expect(result).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
  });
});

describe("revokeApiKey", () => {
  it("sets revoked_at on an active key and revalidates /settings", async () => {
    const { calls, from } = mockSupabase({ data: [{ id: KEY_ID }], error: null });

    const result = await revokeApiKey(KEY_ID);

    expect(result).toEqual({ ok: true });
    expect(from).toHaveBeenCalledWith("api_keys");
    expect(calls.eq).toEqual(["id", KEY_ID]);
    expect(calls.is).toEqual(["revoked_at", null]);
    const update = calls.update as Record<string, unknown>;
    expect(typeof update.revoked_at).toBe("string");
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
  });

  it("rejects a malformed id without touching the database", async () => {
    mockSupabase({ data: [], error: null });

    const result = await revokeApiKey("not-a-uuid");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_failed");
    expect(createClient).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await revokeApiKey(KEY_ID);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("reports an already-revoked or missing key as not_found", async () => {
    mockSupabase({ data: [], error: null });

    const result = await revokeApiKey(KEY_ID);

    expect(result).toEqual({
      ok: false,
      error: { code: "not_found", message: "Chave não encontrada ou já revogada." },
    });
  });

  it("passes a database failure through as internal_error", async () => {
    mockSupabase({ data: null, error: { message: "connection reset" } });

    const result = await revokeApiKey(KEY_ID);

    expect(result).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
  });
});
