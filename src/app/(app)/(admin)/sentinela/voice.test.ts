/**
 * The "Voz" loader: the admin check before any read (the stop flag runs as service
 * role), the Lisbon month's bounds on both queries, the limits from the call config (never the
 * key), and a stop flag that cannot be read as null rather than "available".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const createServiceClient = vi.fn(() => ({}));
const voiceStopped = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient }));
vi.mock("@/lib/voice/supabase-store", () => ({
  createSupabaseCallStore: () => ({ voiceStopped }),
}));

const { loadVoiceSentinela } = await import("./voice");

type Result = { data: unknown; error: { message: string } | null };
type Op = { table: string; filters: [string, string, unknown][] };

function mockClient(tables: Record<string, Result>) {
  const ops: Op[] = [];
  createClient.mockResolvedValue({
    from: (table: string) => {
      const op: Op = { table, filters: [] };
      ops.push(op);
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.limit = () => q;
      for (const f of ["eq", "gte", "lt"]) {
        q[f] = (column: string, value: unknown) => (op.filters.push([f, column, value]), q);
      }
      q.then = (resolve: (r: Result) => unknown) =>
        Promise.resolve(tables[table] ?? { data: [], error: null }).then(resolve);
      return q;
    },
  });
  return ops;
}

// 15 Jul 2026, Lisbon summer time (UTC+1).
const NOW = new Date("2026-07-15T12:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  getAdminUser.mockResolvedValue({ id: "a", email: "a@x.example" });
  voiceStopped.mockResolvedValue(false);
});

describe("loadVoiceSentinela", () => {
  it("reads nothing without an admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    expect(await loadVoiceSentinela(NOW)).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
    expect(voiceStopped).not.toHaveBeenCalled();
  });

  it("queries the voice ledger and the calls inside the Lisbon month, with the env limits", async () => {
    vi.stubEnv("ATLAS_CALL_MONTH_EUR", "25");
    vi.stubEnv("ATLAS_CALL_DAY_MINUTES", "90");
    vi.stubEnv("ATLAS_CALL_MAX_MINUTES", "20");
    const ops = mockClient({
      usage_ledger: {
        data: [
          { cost_eur: 0.5, occurred_at: "2026-07-01T08:00:00Z" },
          { cost_eur: 0.25, occurred_at: "2026-07-15T11:00:00Z" },
        ],
        error: null,
      },
      atlas_calls: {
        data: [
          {
            id: "c",
            started_at: "2026-07-15T11:00:00Z",
            ended_at: "2026-07-15T11:10:00Z",
            seconds: 600,
            max_seconds: 1200,
            cost_eur: 0.25,
          },
        ],
        error: null,
      },
    });
    const data = await loadVoiceSentinela(NOW);
    expect(data).toMatchObject({
      monthEur: 0.75,
      callsThisMonth: 2,
      daySeconds: 600,
      openCall: false,
      stopped: false,
      limits: { maxMinutes: 20, dayMinutes: 90, monthEur: 25 },
    });
    expect(JSON.stringify(data)).not.toMatch(/apiKey|GEMINI/i);
    expect(data?.configured).toBe(false);
    const from = "2026-06-30T23:00:00.000Z";
    const to = "2026-07-31T23:00:00.000Z";
    expect(ops.find((op) => op.table === "usage_ledger")?.filters).toEqual([
      ["eq", "meter", "voice"],
      ["gte", "occurred_at", from],
      ["lt", "occurred_at", to],
    ]);
    expect(ops.find((op) => op.table === "atlas_calls")?.filters).toEqual([
      ["gte", "started_at", from],
      ["lt", "started_at", to],
    ]);
  });

  it("says that calls can start when the key is set, never the key", async () => {
    vi.stubEnv("GEMINI_VOICE_API_KEY", "voice-key-value");
    mockClient({});
    const data = await loadVoiceSentinela(NOW);
    expect(data?.configured).toBe(true);
    expect(JSON.stringify(data)).not.toContain("voice-key-value");
  });

  it("a stop flag that cannot be read is null, and a failed query is null in its field", async () => {
    voiceStopped.mockRejectedValue(new Error("rpc down"));
    mockClient({ usage_ledger: { data: null, error: { message: "boom" } } });
    const data = await loadVoiceSentinela(NOW);
    expect(data?.stopped).toBeNull();
    expect(data?.monthEur).toBeNull();
    expect(data?.callsThisMonth).toBeNull();
    expect(data?.daySeconds).toBe(0);
  });
});
