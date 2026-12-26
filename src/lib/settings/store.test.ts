import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createServiceClient = vi.fn();
const createClient = vi.fn();

vi.mock("@/lib/supabase/service", () => ({ createServiceClient }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));

const {
  getAppSetting,
  invalidateTriageSettingsCache,
  legacyEnvTriageSettings,
  resolveTriageSettings,
  setAppSetting,
} = await import("./store");
const { DEFAULT_LLM_TRIAGE_SETTINGS } = await import("./llm");

const ENV = { ...process.env };

type Result = { data: unknown; error: { message: string } | null };

/** Chainable `supabase.from(...)` stand-in, same style as `src/actions/settings.test.ts`. */
function mockReads(result: Result) {
  const calls: Record<string, unknown> = {};
  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: (column: string, value: unknown) => ((calls.eq = [column, value]), builder),
    maybeSingle: () => Promise.resolve(result),
  };
  const from = vi.fn((table: string) => {
    calls.table = table;
    return builder;
  });
  createServiceClient.mockReturnValue({ from });
  return { calls, from };
}

function mockWrites(result: { error: { message: string } | null }) {
  const calls: Record<string, unknown> = {};
  const builder: Record<string, unknown> = {
    upsert: (values: unknown) => ((calls.upsert = values), Promise.resolve(result)),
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
  invalidateTriageSettingsCache();
  process.env = { ...ENV };
  delete process.env.ATLAS_LLM_PROVIDER;
  delete process.env.GEMINI_MODEL;
  delete process.env.DEEPSEEK_MODEL;
});

afterEach(() => {
  process.env = { ...ENV };
});

describe("getAppSetting", () => {
  it("reads one row through the service-role client (no session in the monitor route)", async () => {
    const { calls, from } = mockReads({ data: { value: { a: 1 } }, error: null });

    await expect(getAppSetting("llm.triage")).resolves.toEqual({ a: 1 });

    expect(from).toHaveBeenCalledWith("app_settings");
    expect(calls.eq).toEqual(["key", "llm.triage"]);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("returns null when the row is absent", async () => {
    mockReads({ data: null, error: null });
    await expect(getAppSetting("llm.triage")).resolves.toBeNull();
  });

  it("throws on a database error", async () => {
    mockReads({ data: null, error: { message: "connection reset" } });
    await expect(getAppSetting("llm.triage")).rejects.toThrow("connection reset");
  });
});

describe("setAppSetting", () => {
  it("upserts through the cookie-backed client so RLS still applies", async () => {
    const { calls, from } = mockWrites({ error: null });

    await setAppSetting("llm.triage", { primary: 1 } as never, "admin-id");

    expect(from).toHaveBeenCalledWith("app_settings");
    const upsert = calls.upsert as Record<string, unknown>;
    expect(upsert.key).toBe("llm.triage");
    expect(upsert.updated_by).toBe("admin-id");
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("throws on a database error", async () => {
    mockWrites({ error: { message: "permission denied" } });
    await expect(setAppSetting("llm.triage", {} as never, null)).rejects.toThrow(
      "permission denied",
    );
  });
});

describe("legacyEnvTriageSettings", () => {
  it("returns null when no legacy var is set", () => {
    expect(legacyEnvTriageSettings()).toBeNull();
  });

  it("maps ATLAS_LLM_PROVIDER + *_MODEL to a primary/fallback pair", () => {
    process.env.ATLAS_LLM_PROVIDER = "deepseek";
    process.env.DEEPSEEK_MODEL = "deepseek-v4-pro";
    process.env.GEMINI_MODEL = "gemini-3-flash-preview";

    expect(legacyEnvTriageSettings()).toEqual({
      primary: { provider: "deepseek", model: "deepseek-v4-pro" },
      fallback: { provider: "gemini", model: "gemini-3-flash-preview" },
    });
  });

  it("defaults an unknown provider name to gemini", () => {
    process.env.ATLAS_LLM_PROVIDER = "not-a-provider";
    expect(legacyEnvTriageSettings()?.primary.provider).toBe("gemini");
  });
});

describe("resolveTriageSettings", () => {
  it("prefers a valid llm.triage row", async () => {
    const row = {
      primary: { provider: "openrouter", model: "google/gemini-3.6-flash" },
      fallback: null,
    };
    mockReads({ data: { value: row }, error: null });

    await expect(resolveTriageSettings()).resolves.toEqual(row);
  });

  it("ignores a row that fails the schema and uses the legacy env chain", async () => {
    mockReads({ data: { value: { primary: { provider: "anthropic" } } }, error: null });
    process.env.ATLAS_LLM_PROVIDER = "gemini";

    await expect(resolveTriageSettings()).resolves.toEqual({
      primary: { provider: "gemini", model: "gemini-3.8-flash" },
      fallback: { provider: "deepseek", model: "deepseek-flash" },
    });
  });

  it("falls back to the ADR-0010 default pair with no row and no env", async () => {
    mockReads({ data: null, error: null });
    await expect(resolveTriageSettings()).resolves.toEqual(DEFAULT_LLM_TRIAGE_SETTINGS);
  });

  it("survives an unreachable database", async () => {
    createServiceClient.mockImplementation(() => {
      throw new Error("no service key");
    });
    await expect(resolveTriageSettings()).resolves.toEqual(DEFAULT_LLM_TRIAGE_SETTINGS);
  });

  it("caches within the TTL and re-reads after invalidation", async () => {
    const { from } = mockReads({ data: null, error: null });

    await resolveTriageSettings();
    await resolveTriageSettings();
    expect(from).toHaveBeenCalledTimes(1);

    invalidateTriageSettingsCache();
    await resolveTriageSettings();
    expect(from).toHaveBeenCalledTimes(2);
  });
});
