/**
 * The Sentinela loader: the admin check comes before any read (the overview runs as
 * service_role), a failed read becomes a sentence, and mandates carry their spend from the overview.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const createServiceClient = vi.fn();
const bifrostAdminFromEnv = vi.fn(() => null);

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient }));
vi.mock("@/lib/sentinel/deps", () => ({ bifrostAdminFromEnv }));

const { loadSentinelaPage } = await import("./data");

const AGENT = "aaaaaaaa-0000-4000-8000-000000000001";
const MANDATE = "bbbbbbbb-0000-4000-8000-000000000001";
const PROJECT = "11111111-0000-4000-8000-000000000001";
const NOW = new Date("2026-11-10T19:30:00.000Z");

type Result = { data: unknown; error: { message: string } | null };
function chain(result: Result) {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "order", "limit", "neq", "is", "not"]) q[m] = () => q;
  q.then = (resolve: (v: Result) => unknown) => Promise.resolve(result).then(resolve);
  return q;
}

const TABLES: Record<string, Result> = {
  mandates: {
    data: [
      {
        id: MANDATE,
        agent_id: AGENT,
        role: "builder",
        status: "active",
        paused_reason: null,
        meter: "api",
        project_ids: [PROJECT],
        capabilities: ["project.read"],
        allowed_models: ["deepseek/deepseek-v4-flash"],
        eur_per_run: 1,
        eur_per_day: 5,
        eur_per_month: 50,
        tokens_per_minute: null,
        expires_at: "2026-12-10T19:30:00+00:00",
        created_at: "2026-11-10T19:30:00+00:00",
        gateway_key_id: null,
      },
    ],
    error: null,
  },
  mandate_templates: { data: [], error: null },
  agents: {
    data: [{ id: AGENT, slug: "builder-1", name: "Builder", kind: "ai", active: true }],
    error: null,
  },
  projects: { data: [{ id: PROJECT, name: "torrelume", status: "active" }], error: null },
  gateway_priced_models: {
    data: [
      {
        model: "deepseek/deepseek-v4-flash",
        provider: "deepseek",
        eur_in_per_mtok: 0.39,
        eur_out_per_mtok: 1.18,
      },
    ],
    error: null,
  },
  sentinel_events: { data: [], error: null },
  // Newest first, as the query orders them: the second row of the mandate is older and dropped.
  agent_sessions: {
    data: [
      {
        id: "55555555-0000-4000-8000-000000000002",
        mandate_id: MANDATE,
        agent_id: AGENT,
        project_id: PROJECT,
        cwd_name: "wt-torrelume-wave-a",
        model: "claude-opus-5-6",
        started_at: "2026-11-10T18:00:00+00:00",
        last_event_at: "2026-11-10T19:20:00+00:00",
        ended_at: null,
      },
      {
        id: "55555555-0000-4000-8000-000000000001",
        mandate_id: MANDATE,
        agent_id: AGENT,
        project_id: null,
        cwd_name: "old",
        model: null,
        started_at: "2026-11-09T10:00:00+00:00",
        last_event_at: "2026-11-09T11:00:00+00:00",
        ended_at: "2026-11-09T11:00:00+00:00",
      },
    ],
    error: null,
  },
  api_keys: {
    data: [
      {
        mandate_id: MANDATE,
        key_prefix: "gsk_Ab3d",
        created_at: "2026-11-10T19:30:00+00:00",
        last_used_at: null,
        revoked_at: null,
      },
    ],
    error: null,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue({ id: "admin" });
  createClient.mockResolvedValue({
    from: (table: string) => chain(TABLES[table] ?? { data: null, error: { message: "x" } }),
  });
  createServiceClient.mockReturnValue({
    rpc: vi.fn(async () => ({
      data: {
        spend: {
          today_eur: 1,
          month_eur: 2,
          by_mandate: [{ mandate_id: MANDATE, today_eur: 1, month_eur: 2 }],
        },
        heartbeats: [],
      },
      error: null,
    })),
  });
});

describe("loadSentinelaPage", () => {
  it("reads nothing without an admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    const data = await loadSentinelaPage(NOW);
    expect(data.errors).toEqual(["Sessão de administrador necessária."]);
    expect(createClient).not.toHaveBeenCalled();
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("maps mandates with agent, project names, key prefixes and the overview's spend", async () => {
    const data = await loadSentinelaPage(NOW);
    expect(data.errors).toEqual([]);
    expect(data.mandates[0]).toMatchObject({
      agentSlug: "builder-1",
      projectNames: ["torrelume"],
      keys: [{ prefix: "gsk_Ab3d" }],
      spend: { todayEur: 1, monthEur: 2 },
    });
    expect(data.pricedModels[0]).toEqual({
      model: "deepseek/deepseek-v4-flash",
      provider: "deepseek",
      eurInPerMtok: 0.39,
      eurOutPerMtok: 1.18,
    });
    // The latest session per mandate, from agent_sessions.
    expect(data.sessions).toEqual([
      {
        id: "55555555-0000-4000-8000-000000000002",
        mandateId: MANDATE,
        agentSlug: "builder-1",
        projectName: "torrelume",
        cwdName: "wt-torrelume-wave-a",
        model: "claude-opus-5-6",
        startedAt: "2026-11-10T18:00:00+00:00",
        lastEventAt: "2026-11-10T19:20:00+00:00",
        endedAt: null,
      },
    ]);
    expect(data.gatewayConfigured).toBe(false);
  });

  it("a failed overview is a sentence, not zeros", async () => {
    createServiceClient.mockReturnValue({
      rpc: vi.fn(async () => ({ data: null, error: { message: "boom" } })),
    });
    const data = await loadSentinelaPage(NOW);
    expect(data.overview).toBeNull();
    expect(data.errors).toContain("Não foi possível ler os gastos e os sinais de vida.");
    expect(data.mandates[0]?.spend).toEqual({ todayEur: 0, monthEur: 0 });
  });

  // An agents-only failure flags the agents, not the mandates that did load.
  it("keeps the mandates when only the agents read fails, and flags each failure apart", async () => {
    const tables: Record<string, Result> = {
      ...TABLES,
      agents: { data: null, error: { message: "agents down" } },
    };
    createClient.mockResolvedValue({
      from: (table: string) => chain(tables[table] ?? { data: null, error: { message: "x" } }),
    });
    const data = await loadSentinelaPage(NOW);
    expect(data.failed).toEqual({ mandates: false, agents: true, events: false });
    expect(data.mandates).toHaveLength(1);
    expect(data.mandates[0]).toMatchObject({ id: MANDATE, agentName: "agente desconhecido" });
    expect(data.errors).toContain("Não foi possível ler os agentes.");

    const mandatesDown: Record<string, Result> = {
      ...TABLES,
      mandates: { data: null, error: { message: "mandates down" } },
    };
    createClient.mockResolvedValue({
      from: (table: string) =>
        chain(mandatesDown[table] ?? { data: null, error: { message: "x" } }),
    });
    expect((await loadSentinelaPage(NOW)).failed).toEqual({
      mandates: true,
      agents: false,
      events: false,
    });
  });
});
