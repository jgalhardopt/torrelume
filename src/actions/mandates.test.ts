/**
 * The Sentinela page's levers: admin first, Zod second, the owner's cookie session third
 * (RLS + the RPCs' own is_admin), and a minted key that only ever goes back to the caller.
 * An api mandate is born with its gateway key (insert → POST → bind → mint),
 * never one without the other, and "Nova chave" / resume / extend repair a missing one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const revalidatePath = vi.fn();
const runReconcile = vi.fn();
const createReconcileDeps = vi.fn(() => ({ marker: "deps" }));
const runGatewayStep = vi.fn();
const gatewayGrantFromEnv = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/sentinel/deps", () => ({ createReconcileDeps }));
vi.mock("@/lib/sentinel/reconcile", () => ({ runReconcile }));
// The real virtualKeySpec (the POST body); only the env lookup and the PUT step are stubbed.
vi.mock("@/lib/sentinel/gateway-grant", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sentinel/gateway-grant")>()),
  runGatewayStep,
  gatewayGrantFromEnv,
}));

const { BifrostError } = await import("@/lib/sentinel/bifrost");
const {
  createMandateFromTemplate,
  extendMandate,
  mintKey,
  pauseMandate,
  resolveSentinelEvent,
  resumeMacSessions,
  resumeMandate,
  revokeMandate,
  setMandateBudget,
} = await import("./mandates");
// The real Bifrost client and step runner, for the budget edit's exact PUT.
const realGrant = await vi.importActual<typeof import("@/lib/sentinel/gateway-grant")>(
  "@/lib/sentinel/gateway-grant",
);

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const AGENT = "aaaaaaaa-0000-4000-8000-000000000001";
const PROJECT = "11111111-0000-4000-8000-000000000001";
const MANDATE = "bbbbbbbb-0000-4000-8000-000000000001";
// A placeholder in the real key shape (gsk_ + 32 base64url): never a real credential.
const KEY = "gsk_0123456789abcdef0123456789abcdef";
// Bifrost's shape ("sk-bf-" + a UUID), a placeholder too.
const VK_VALUE = "sk-bf-00000000-0000-4000-8000-00000000c0de";
const VK_ID = "aa5e3b67-0000-4000-8000-000000000001";
const EXPIRES = "2099-12-10T19:30:00.000+00:00";

/** The mandate row as the insert (or a read) returns it. */
const API_ROW = {
  id: MANDATE,
  status: "active",
  meter: "api",
  allowed_models: ["deepseek/deepseek-v4-flash"],
  eur_per_day: 5,
  eur_per_month: 50,
  tokens_per_minute: 200000,
  expires_at: EXPIRES,
  gateway_key_id: null,
};
const PRICED_ROWS = [{ model: "deepseek/deepseek-v4-flash", provider: "deepseek" }];
const BOUND = {
  data: { ok: true, changed: true, mandate_id: MANDATE, gateway_key_id: VK_ID },
  error: null,
};

function fakeGrant(overrides: Record<string, unknown> = {}) {
  const grant = {
    createVirtualKey: vi.fn(async (_spec: unknown) => ({ id: VK_ID, value: VK_VALUE })),
    deleteVirtualKey: vi.fn(async (_id: string) => {}),
    enableVirtualKey: vi.fn(async (_id: string) => {}),
    setVirtualKeyExpiry: vi.fn(async (_id: string, _at: string) => {}),
    ...overrides,
  };
  gatewayGrantFromEnv.mockReturnValue(grant);
  return grant;
}

const BUILDER = {
  role: "builder",
  capabilities: ["project.read", "task.read", "task.write"],
  allowed_models: ["deepseek/deepseek-v4-flash", "deepseek-flash"],
  eur_per_run: 1,
  eur_per_day: 5,
  eur_per_month: 50,
  tokens_per_minute: 200000,
  meter: "api",
};
const MAC = {
  ...BUILDER,
  role: "mac_sessions",
  allowed_models: ["claude-opus-5-6"],
  eur_per_run: null,
  eur_per_day: null,
  eur_per_month: null,
  tokens_per_minute: null,
  meter: "subscription",
};

type Result = { data: unknown; error: { message: string; code?: string } | null };

/** A chainable PostgREST stand-in: every builder method returns itself; awaiting it gives `result`. */
function query(result: Result) {
  const calls: { method: string; args: unknown[] }[] = [];
  const q: Record<string, unknown> = {};
  for (const method of [
    "select",
    "insert",
    "update",
    "eq",
    "in",
    "neq",
    "not",
    "is",
    "order",
    "limit",
  ]) {
    q[method] = (...args: unknown[]) => {
      calls.push({ method, args });
      return q;
    };
  }
  q.maybeSingle = async () => result;
  q.single = async () => result;
  q.then = (resolve: (value: Result) => unknown) => Promise.resolve(result).then(resolve);
  return Object.assign(q, { calls });
}

function client(
  tables: Record<string, Result | Result[]>,
  rpcs: Record<string, Result | Result[]> = {},
) {
  const queues = Object.fromEntries(
    Object.entries(tables).map(([k, v]) => [k, Array.isArray(v) ? [...v] : [v]]),
  );
  const rpcQueues = Object.fromEntries(
    Object.entries(rpcs).map(([k, v]) => [k, Array.isArray(v) ? [...v] : [v]]),
  );
  const made: Record<string, ReturnType<typeof query>[]> = {};
  const from = vi.fn((table: string) => {
    const queue = queues[table];
    const next = queue && queue.length > 1 ? queue.shift() : queue?.[0];
    const q = query(next ?? { data: null, error: { message: `unexpected table ${table}` } });
    (made[table] ??= []).push(q);
    return q;
  });
  const rpc = vi.fn(async (name: string) => {
    const queue = rpcQueues[name];
    const next = queue && queue.length > 1 ? queue.shift() : queue?.[0];
    return next ?? { data: null, error: { message: `unexpected rpc ${name}` } };
  });
  const c = { from, rpc, made };
  createClient.mockResolvedValue(c);
  return c;
}

const minted = {
  id: "cccccccc-0000-4000-8000-000000000001",
  key: KEY,
  prefix: KEY.slice(0, 8),
  name: "mandate:builder-1:builder",
  mandate_id: MANDATE,
  agent_id: AGENT,
  expires_at: "2099-12-10T19:30:00.000+00:00",
};

/** `mandate_rotate_key` (081): the mint plus the two previous keys it revoked. */
const rotated = {
  ...minted,
  revoked: 2,
  revoked_key_ids: ["cccccccc-0000-4000-8000-0000000000a1", "cccccccc-0000-4000-8000-0000000000a2"],
};

const consoleSpies = () =>
  (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
  runReconcile.mockResolvedValue({
    gateway: "not_configured",
    keys: 0,
    disabled: 0,
    deleted: 0,
    failed: 0,
    drift: 0,
  });
  runGatewayStep.mockResolvedValue("not_needed");
  gatewayGrantFromEnv.mockReturnValue(null);
});

const order = (fn: { mock: { invocationCallOrder: number[] } }, index = 0) =>
  fn.mock.invocationCallOrder[index] ?? Number.NaN;

/** The invocation order of the client's call matching `pick` (a table or an RPC name). */
function callOrder(
  fn: { mock: { calls: unknown[][]; invocationCallOrder: number[] } },
  name: string,
  nth = 0,
): number {
  const hits = fn.mock.calls
    .map((args, i) => (args[0] === name ? fn.mock.invocationCallOrder[i] : undefined))
    .filter((n): n is number => n !== undefined);
  return hits[nth] ?? Number.NaN;
}

describe("every lever checks the admin first", () => {
  it.each([
    [
      "createMandateFromTemplate",
      () =>
        createMandateFromTemplate({ role: "builder", agentId: AGENT, projectIds: [], models: [] }),
    ],
    ["mintKey", () => mintKey(MANDATE)],
    ["pauseMandate", () => pauseMandate(MANDATE, "x")],
    ["resumeMandate", () => resumeMandate(MANDATE)],
    ["resumeMacSessions", () => resumeMacSessions()],
    ["revokeMandate", () => revokeMandate(MANDATE, "x")],
    ["extendMandate", () => extendMandate(MANDATE, "2026-12-30T00:00:00.000Z")],
    ["resolveSentinelEvent", () => resolveSentinelEvent(4)],
    [
      "setMandateBudget",
      () => setMandateBudget(MANDATE, { eurPerDay: 2, eurPerMonth: 50, tokensPerMinute: 1000 }),
    ],
  ])("%s: no admin → unauthorized, no client", async (_name, call) => {
    getAdminUser.mockResolvedValue(null);
    const result = await call();
    expect(result).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("createMandateFromTemplate", () => {
  it("refuses a last day that has passed or lies more than a year ahead, before any read", async () => {
    const input = { role: "mac_sessions" as const, agentId: AGENT, projectIds: [], models: [] };
    for (const lastDay of ["2020-01-01", "2999-01-01"]) {
      await expect(createMandateFromTemplate({ ...input, lastDay })).resolves.toMatchObject({
        ok: false,
        error: { code: "validation_failed" },
      });
    }
  });

  it("api: insert → the gateway key (POST) → bind → mint, and both keys come back once", async () => {
    const spies = consoleSpies();
    const grant = fakeGrant();
    const c = client(
      {
        mandate_templates: { data: BUILDER, error: null },
        agents: { data: { id: AGENT, active: true }, error: null },
        gateway_priced_models: { data: PRICED_ROWS, error: null },
        mandates: { data: API_ROW, error: null },
      },
      { mandate_bind_gateway_key: BOUND, mint_mandate_key: { data: minted, error: null } },
    );

    const result = await createMandateFromTemplate({
      role: "builder",
      agentId: AGENT,
      projectIds: [PROJECT, PROJECT],
      models: ["deepseek/deepseek-v4-flash"],
    });

    expect(result).toEqual({
      ok: true,
      mandateId: MANDATE,
      minted: {
        mandateId: MANDATE,
        key: KEY,
        prefix: "gsk_0123",
        name: minted.name,
        expiresAt: minted.expires_at,
      },
      gatewayKey: { id: VK_ID, value: VK_VALUE },
    });
    // The POST body: exactly the mandate's model under its provider, its budgets, tokens/min, expiry.
    expect(grant.createVirtualKey).toHaveBeenCalledTimes(1);
    expect(grant.createVirtualKey.mock.calls[0]?.[0]).toEqual({
      name: `m-${MANDATE}`,
      metadata: { mandate_id: MANDATE },
      provider_configs: [
        { provider: "deepseek", allowed_models: ["deepseek-v4-flash"], key_ids: ["*"] },
      ],
      budgets: [
        { max_limit: 5, reset_duration: "1d" },
        { max_limit: 50, reset_duration: "1M" },
      ],
      rate_limit: { token_max_limit: 200000, token_reset_duration: "1m" },
      calendar_aligned: true,
      expires_at: "2099-12-10T19:30:00.000Z",
    });
    expect(c.rpc).toHaveBeenCalledWith("mandate_bind_gateway_key", {
      p_mandate_id: MANDATE,
      p_gateway_key_id: VK_ID,
    });
    // insert → POST → bind → mint
    expect(callOrder(c.from, "mandates")).toBeLessThan(order(grant.createVirtualKey));
    expect(order(grant.createVirtualKey)).toBeLessThan(
      callOrder(c.rpc, "mandate_bind_gateway_key"),
    );
    expect(callOrder(c.rpc, "mandate_bind_gateway_key")).toBeLessThan(
      callOrder(c.rpc, "mint_mandate_key"),
    );
    expect(grant.deleteVirtualKey).not.toHaveBeenCalled();
    expect(grant.enableVirtualKey).not.toHaveBeenCalled();
    const insert = c.made.mandates?.[0]?.calls.find((call) => call.method === "insert")?.args[0];
    expect(insert).toMatchObject({
      agent_id: AGENT,
      role: "builder",
      project_ids: [PROJECT],
      allowed_models: ["deepseek/deepseek-v4-flash"],
      eur_per_day: 5,
      meter: "api",
    });
    expect(c.rpc).toHaveBeenCalledWith("mint_mandate_key", { p_mandate_id: MANDATE });
    expect(revalidatePath).toHaveBeenCalledWith("/sentinela");
    // Neither plaintext reaches a log line.
    for (const spy of spies) {
      for (const args of spy.mock.calls) {
        expect(JSON.stringify(args)).not.toContain(KEY);
        expect(JSON.stringify(args)).not.toContain(VK_VALUE);
      }
    }
  });

  it("api with no gateway configured: refused before anything is written", async () => {
    const c = client({
      mandate_templates: { data: BUILDER, error: null },
      agents: { data: { id: AGENT, active: true }, error: null },
      gateway_priced_models: { data: PRICED_ROWS, error: null },
      mandates: { data: API_ROW, error: null },
    });
    const result = await createMandateFromTemplate({
      role: "builder",
      agentId: AGENT,
      projectIds: [],
      models: ["deepseek/deepseek-v4-flash"],
    });
    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(result.ok ? "" : result.error.message).toContain("gateway LLM ainda não está instalado");
    expect(result).not.toHaveProperty("mandateId");
    expect(c.made.mandates).toBeUndefined();
    expect(c.rpc).not.toHaveBeenCalled();
  });

  it("api, the gateway refuses the key: the mandate is revoked, nothing bound or minted", async () => {
    const grant = fakeGrant({
      createVirtualKey: vi.fn(async () => {
        throw new BifrostError("unreachable");
      }),
    });
    const c = client(
      {
        mandate_templates: { data: BUILDER, error: null },
        agents: { data: { id: AGENT, active: true }, error: null },
        gateway_priced_models: { data: PRICED_ROWS, error: null },
        mandates: [
          { data: API_ROW, error: null },
          { data: [{ id: MANDATE }], error: null },
        ],
      },
      { mandate_bind_gateway_key: BOUND, mint_mandate_key: { data: minted, error: null } },
    );
    const result = await createMandateFromTemplate({
      role: "builder",
      agentId: AGENT,
      projectIds: [],
      models: ["deepseek/deepseek-v4-flash"],
    });
    expect(result).toMatchObject({ ok: false, mandateId: MANDATE });
    expect(result.ok ? "" : result.error.message).toContain("o mandato foi revogado");
    expect(result).not.toHaveProperty("gatewayKey");
    expect(c.made.mandates?.[1]?.calls.find((call) => call.method === "update")?.args[0]).toEqual({
      status: "revoked",
      paused_reason: "gateway: chave não criada",
    });
    expect(c.rpc).not.toHaveBeenCalled();
    expect(grant.deleteVirtualKey).not.toHaveBeenCalled();
  });

  it.each([
    [
      "refused",
      { data: { ok: false, reason: "gateway_key_in_use", mandate_id: MANDATE }, error: null },
    ],
    ["fails", { data: null, error: { message: "connection reset" } }],
  ])(
    "api, the bind %s: the virtual key is deleted and the mandate revoked, no mint",
    async (_label, bind) => {
      const grant = fakeGrant();
      const c = client(
        {
          mandate_templates: { data: BUILDER, error: null },
          agents: { data: { id: AGENT, active: true }, error: null },
          gateway_priced_models: { data: PRICED_ROWS, error: null },
          mandates: [
            { data: API_ROW, error: null },
            { data: [{ id: MANDATE }], error: null },
          ],
        },
        { mandate_bind_gateway_key: bind, mint_mandate_key: { data: minted, error: null } },
      );
      const result = await createMandateFromTemplate({
        role: "builder",
        agentId: AGENT,
        projectIds: [],
        models: ["deepseek/deepseek-v4-flash"],
      });
      expect(result).toMatchObject({ ok: false, mandateId: MANDATE });
      expect(result).not.toHaveProperty("gatewayKey");
      expect(JSON.stringify(result)).not.toContain(VK_VALUE);
      expect(grant.deleteVirtualKey).toHaveBeenCalledWith(VK_ID);
      expect(c.made.mandates?.[1]?.calls.find((call) => call.method === "update")?.args[0]).toEqual(
        { status: "revoked", paused_reason: "gateway: chave não registada no mandato" },
      );
      expect(c.rpc).not.toHaveBeenCalledWith("mint_mandate_key", expect.anything());
    },
  );

  it("api, the plain name is taken (409): one retry under a suffixed name", async () => {
    const grant = fakeGrant();
    grant.createVirtualKey
      .mockRejectedValueOnce(new BifrostError("http_error", 409))
      .mockResolvedValueOnce({ id: VK_ID, value: VK_VALUE });
    client(
      {
        mandate_templates: { data: BUILDER, error: null },
        agents: { data: { id: AGENT, active: true }, error: null },
        gateway_priced_models: { data: PRICED_ROWS, error: null },
        mandates: { data: API_ROW, error: null },
      },
      { mandate_bind_gateway_key: BOUND, mint_mandate_key: { data: minted, error: null } },
    );
    const result = await createMandateFromTemplate({
      role: "builder",
      agentId: AGENT,
      projectIds: [],
      models: ["deepseek/deepseek-v4-flash"],
    });
    expect(result).toMatchObject({ ok: true, gatewayKey: { id: VK_ID } });
    const names = grant.createVirtualKey.mock.calls.map(
      (args) => (args[0] as { name: string }).name,
    );
    expect(names[0]).toBe(`m-${MANDATE}`);
    expect(names[1]).toMatch(new RegExp(`^m-${MANDATE}-[a-z0-9]{1,16}$`));
  });

  it("api, the torrelume mint is refused after the bind: the gateway key still comes back (now or never)", async () => {
    fakeGrant();
    client(
      {
        mandate_templates: { data: BUILDER, error: null },
        agents: { data: { id: AGENT, active: true }, error: null },
        gateway_priced_models: { data: PRICED_ROWS, error: null },
        mandates: { data: API_ROW, error: null },
      },
      {
        mandate_bind_gateway_key: BOUND,
        mint_mandate_key: {
          data: null,
          error: { message: "mint_mandate_key: the mandate's agent is inactive" },
        },
      },
    );
    const result = await createMandateFromTemplate({
      role: "builder",
      agentId: AGENT,
      projectIds: [],
      models: ["deepseek/deepseek-v4-flash"],
    });
    expect(result).toMatchObject({
      ok: false,
      mandateId: MANDATE,
      gatewayKey: { id: VK_ID, value: VK_VALUE },
    });
    expect(result.ok ? "" : result.error.message).toContain("Nova chave");
  });

  it("refuses an unpriced model on the API meter before writing anything", async () => {
    const c = client({
      mandate_templates: { data: BUILDER, error: null },
      agents: { data: { id: AGENT, active: true }, error: null },
      gateway_priced_models: { data: PRICED_ROWS, error: null },
    });
    const grant = fakeGrant();
    const result = await createMandateFromTemplate({
      role: "builder",
      agentId: AGENT,
      projectIds: [],
      models: ["deepseek/deepseek-v4-flash", "deepseek-flash"],
    });
    expect(grant.createVirtualKey).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(result.ok ? "" : result.error.message).toContain("deepseek-flash");
    expect(c.made.mandates).toBeUndefined();
    expect(c.rpc).not.toHaveBeenCalled();
  });

  it("refuses a Claude model on the API meter before writing anything", async () => {
    const c = client({
      mandate_templates: { data: BUILDER, error: null },
      agents: { data: { id: AGENT, active: true }, error: null },
      gateway_priced_models: { data: PRICED_ROWS, error: null },
    });
    const grant = fakeGrant();
    const result = await createMandateFromTemplate({
      role: "builder",
      agentId: AGENT,
      projectIds: [],
      models: ["deepseek/deepseek-v4-flash", "claude-sonnet-5-6"],
    });
    expect(grant.createVirtualKey).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(result.ok ? "" : result.error.message).toContain("só correm na subscrição");
    expect(result.ok ? "" : result.error.message).toContain("claude-sonnet-5-6");
    expect(c.made.mandates).toBeUndefined();
    expect(c.rpc).not.toHaveBeenCalled();
  });

  it("an API mandate needs at least one model", async () => {
    client({
      mandate_templates: { data: { ...BUILDER, allowed_models: [] }, error: null },
      agents: { data: { id: AGENT, active: true }, error: null },
    });
    const result = await createMandateFromTemplate({
      role: "builder",
      agentId: AGENT,
      projectIds: [],
      models: [],
    });
    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
  });

  it("a subscription template keeps its models and skips the price list", async () => {
    const c = client(
      {
        mandate_templates: { data: MAC, error: null },
        agents: { data: { id: AGENT, active: true }, error: null },
        mandates: { data: { id: MANDATE }, error: null },
      },
      { mint_mandate_key: { data: minted, error: null } },
    );
    const result = await createMandateFromTemplate({
      role: "mac_sessions",
      agentId: AGENT,
      projectIds: [PROJECT],
      models: [],
    });
    expect(result.ok).toBe(true);
    // The subscription meter has no gateway key: no gateway lookup, nothing created.
    expect(result).not.toHaveProperty("gatewayKey");
    expect(gatewayGrantFromEnv).not.toHaveBeenCalled();
    expect(c.rpc).not.toHaveBeenCalledWith("mandate_bind_gateway_key", expect.anything());
    expect(c.made.gateway_priced_models).toBeUndefined();
    expect(
      c.made.mandates?.[0]?.calls.find((call) => call.method === "insert")?.args[0],
    ).toMatchObject({
      meter: "subscription",
      allowed_models: ["claude-opus-5-6"],
    });
  });

  it("refuses an inactive agent and an invalid role", async () => {
    client({
      mandate_templates: { data: BUILDER, error: null },
      agents: { data: { id: AGENT, active: false }, error: null },
    });
    expect(
      await createMandateFromTemplate({
        role: "builder",
        agentId: AGENT,
        projectIds: [],
        models: ["x"],
      }),
    ).toMatchObject({ ok: false, error: { message: "O agente está inativo." } });
    expect(
      await createMandateFromTemplate({ role: "root", agentId: AGENT, projectIds: [], models: [] }),
    ).toMatchObject({ ok: false, error: { code: "validation_failed" } });
  });

  it("when the mint is refused the mandate exists and says so, without the database's text", async () => {
    client(
      {
        mandate_templates: { data: MAC, error: null },
        agents: { data: { id: AGENT, active: true }, error: null },
        mandates: { data: { id: MANDATE }, error: null },
      },
      {
        mint_mandate_key: {
          data: null,
          error: { message: "mint_mandate_key: the mandate's agent is inactive" },
        },
      },
    );
    const result = await createMandateFromTemplate({
      role: "mac_sessions",
      agentId: AGENT,
      projectIds: [],
      models: [],
    });
    expect(result).toMatchObject({ ok: false, mandateId: MANDATE });
    expect(result.ok ? "" : result.error.message).toContain("Nova chave");
  });
});

describe("mintKey", () => {
  it("rotates through mandate_rotate_key: the key once, how many old keys it revoked", async () => {
    const c = client(
      {
        mandates: { data: { ...API_ROW, meter: "subscription", allowed_models: [] }, error: null },
      },
      {
        mandate_rotate_key: [
          { data: rotated, error: null },
          {
            data: null,
            error: { message: "mint_mandate_key: model(s) not priced by the gateway: x" },
          },
        ],
      },
    );
    const first = await mintKey(MANDATE);
    expect(first).toEqual({ ok: true, minted: expect.objectContaining({ key: KEY }), revoked: 2 });
    // Never mint_mandate_key alone (the old keys would keep working).
    expect(c.rpc).toHaveBeenCalledWith("mandate_rotate_key", { p_mandate_id: MANDATE });
    expect(c.rpc).not.toHaveBeenCalledWith("mint_mandate_key", expect.anything());
    expect(await mintKey(MANDATE)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("sem preço") },
    });
    expect(await mintKey("not-a-uuid")).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
  });

  it("a paused mandate is refused with mint_mandate_key's sentence (nothing was revoked)", async () => {
    client(
      { mandates: { data: { ...API_ROW, status: "paused" }, error: null } },
      {
        mandate_rotate_key: {
          data: null,
          error: {
            message:
              "mint_mandate_key: mandate x is paused (keys come only from an active, unexpired mandate)",
          },
        },
      },
    );
    expect(await mintKey(MANDATE)).toEqual({
      ok: false,
      error: {
        code: "validation_failed",
        message: "Só um mandato ativo e dentro da validade recebe chaves.",
      },
    });
  });

  it("an answer without the revoked count is not trusted", async () => {
    client(
      { mandates: { data: { ...API_ROW, gateway_key_id: "vk-1" }, error: null } },
      { mandate_rotate_key: { data: minted, error: null } },
    );
    expect(await mintKey(MANDATE)).toMatchObject({ ok: false, error: { code: "internal_error" } });
  });
});

describe("mintKey ('Nova chave') keeps the gateway key consistent", () => {
  it("an active api mandate with a key: only the torrelume key, no gateway call", async () => {
    const grant = fakeGrant();
    client(
      { mandates: { data: { ...API_ROW, gateway_key_id: "vk-1" }, error: null } },
      { mandate_rotate_key: { data: rotated, error: null } },
    );
    expect(await mintKey(MANDATE)).toEqual({
      ok: true,
      minted: expect.objectContaining({ key: KEY }),
      revoked: 2,
    });
    expect(grant.createVirtualKey).not.toHaveBeenCalled();
  });

  it("an active api mandate without one: rotate, then create + bind the gateway key, shown once", async () => {
    const grant = fakeGrant();
    const c = client(
      {
        mandates: { data: API_ROW, error: null },
        gateway_priced_models: { data: PRICED_ROWS, error: null },
      },
      { mandate_rotate_key: { data: rotated, error: null }, mandate_bind_gateway_key: BOUND },
    );
    const result = await mintKey(MANDATE);
    expect(result).toEqual({
      ok: true,
      minted: expect.objectContaining({ key: KEY }),
      revoked: 2,
      gateway: "done",
      gatewayKey: { id: VK_ID, value: VK_VALUE },
    });
    expect(callOrder(c.rpc, "mandate_rotate_key")).toBeLessThan(order(grant.createVirtualKey));
    expect(c.rpc).toHaveBeenCalledWith("mandate_bind_gateway_key", {
      p_mandate_id: MANDATE,
      p_gateway_key_id: VK_ID,
    });
  });

  it("the repair cannot run (no gateway, or Bifrost down): the torrelume key still comes back, the step says so", async () => {
    client(
      {
        mandates: { data: API_ROW, error: null },
        gateway_priced_models: { data: PRICED_ROWS, error: null },
      },
      { mandate_rotate_key: { data: rotated, error: null }, mandate_bind_gateway_key: BOUND },
    );
    expect(await mintKey(MANDATE)).toMatchObject({ ok: true, gateway: "not_configured" });
    const grant = fakeGrant({
      createVirtualKey: vi.fn(async () => {
        throw new BifrostError("timeout");
      }),
    });
    const result = await mintKey(MANDATE);
    expect(result).toMatchObject({ ok: true, gateway: "failed" });
    expect(result).not.toHaveProperty("gatewayKey");
    expect(grant.deleteVirtualKey).not.toHaveBeenCalled();
  });
});

describe("pause and revoke", () => {
  it("pauses an active mandate with Alex's reason, then runs the reconciler once", async () => {
    const c = client({ mandates: { data: [{ id: MANDATE }], error: null } });
    const result = await pauseMandate(MANDATE, "  a rever  ");
    expect(result).toEqual({
      ok: true,
      changed: true,
      gateway: { state: "not_configured", disabled: 0, deleted: 0 },
    });
    const calls = c.made.mandates?.[0]?.calls ?? [];
    expect(calls.find((call) => call.method === "update")?.args[0]).toEqual({
      status: "paused",
      paused_reason: "a rever",
    });
    expect(calls.filter((call) => call.method === "eq").map((call) => call.args)).toEqual([
      ["id", MANDATE],
      ["status", "active"],
    ]);
    expect(runReconcile).toHaveBeenCalledTimes(1);
  });

  it("a pause that changes nothing does not touch the gateway; an empty reason is refused", async () => {
    client({ mandates: { data: [], error: null } });
    expect(await pauseMandate(MANDATE, "x")).toEqual({ ok: true, changed: false, gateway: null });
    expect(runReconcile).not.toHaveBeenCalled();
    expect(await pauseMandate(MANDATE, "   ")).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
  });

  it("revokes from active, paused or expired", async () => {
    const c = client({ mandates: { data: [{ id: MANDATE }], error: null } });
    expect(await revokeMandate(MANDATE, "fim")).toMatchObject({ ok: true, changed: true });
    const calls = c.made.mandates?.[0]?.calls ?? [];
    expect(calls.find((call) => call.method === "update")?.args[0]).toEqual({
      status: "revoked",
      paused_reason: "fim",
    });
    expect(calls.find((call) => call.method === "in")?.args).toEqual([
      "status",
      ["active", "paused", "expired"],
    ]);
  });
});

describe("resume (Alex only)", () => {
  it("calls mandate_resume on Alex's session and re-enables only this mandate's gateway key", async () => {
    const c = client(
      {},
      {
        mandate_resume: {
          data: {
            ok: true,
            changed: true,
            mandate_id: MANDATE,
            status: "active",
            meter: "api",
            gateway_key_id: "vk-1",
            expires_at: "2099-12-10T19:30:00+00:00",
          },
          error: null,
        },
      },
    );
    runGatewayStep.mockResolvedValue("done");
    expect(await resumeMandate(MANDATE, "volta")).toEqual({
      ok: true,
      changed: true,
      gateway: "done",
    });
    expect(c.rpc).toHaveBeenCalledWith("mandate_resume", {
      p_mandate_id: MANDATE,
      p_note: "volta",
    });
    expect(runGatewayStep).toHaveBeenCalledWith("vk-1", expect.any(Function));
    expect(runReconcile).not.toHaveBeenCalled();
  });

  it("with a gateway key, resume only enables it (no create, no bind)", async () => {
    const grant = fakeGrant();
    const c = client(
      {},
      {
        mandate_resume: {
          data: {
            ok: true,
            changed: true,
            mandate_id: MANDATE,
            status: "active",
            meter: "api",
            gateway_key_id: "vk-1",
            expires_at: EXPIRES,
          },
          error: null,
        },
      },
    );
    runGatewayStep.mockImplementation(
      async (id: string, step: (g: unknown, id: string) => unknown) => {
        await step(grant, id);
        return "done";
      },
    );
    expect(await resumeMandate(MANDATE)).toEqual({ ok: true, changed: true, gateway: "done" });
    expect(grant.enableVirtualKey).toHaveBeenCalledWith("vk-1");
    expect(grant.createVirtualKey).not.toHaveBeenCalled();
    expect(c.rpc).not.toHaveBeenCalledWith("mandate_bind_gateway_key", expect.anything());
  });

  it("an api mandate without a gateway key gets one on resume (repair), shown once", async () => {
    const grant = fakeGrant();
    client(
      {
        mandates: { data: API_ROW, error: null },
        gateway_priced_models: { data: PRICED_ROWS, error: null },
      },
      {
        mandate_resume: {
          data: {
            ok: true,
            changed: true,
            mandate_id: MANDATE,
            status: "active",
            meter: "api",
            gateway_key_id: null,
            expires_at: EXPIRES,
          },
          error: null,
        },
        mandate_bind_gateway_key: BOUND,
      },
    );
    expect(await resumeMandate(MANDATE)).toEqual({
      ok: true,
      changed: true,
      gateway: "done",
      gatewayKey: { id: VK_ID, value: VK_VALUE },
    });
    expect(grant.createVirtualKey).toHaveBeenCalledTimes(1);
    expect(grant.enableVirtualKey).not.toHaveBeenCalled();
    expect(runGatewayStep).not.toHaveBeenCalled();
  });

  it("turns a refusal into a sentence", async () => {
    client(
      {},
      {
        mandate_resume: {
          data: { ok: false, reason: "mandate_expired", mandate_id: MANDATE },
          error: null,
        },
      },
    );
    expect(await resumeMandate(MANDATE)).toEqual({
      ok: false,
      error: {
        code: "validation_failed",
        message: "O mandato expirou: prolonga a validade primeiro.",
      },
    });
    expect(runGatewayStep).not.toHaveBeenCalled();
  });

  it("resumes every paused Mac-sessions mandate", async () => {
    const c = client(
      { mandates: { data: [{ id: MANDATE }, { id: AGENT }], error: null } },
      {
        mandate_resume: [
          {
            data: {
              ok: true,
              changed: true,
              mandate_id: MANDATE,
              status: "active",
              meter: "subscription",
              gateway_key_id: null,
              expires_at: "2099-12-10T19:30:00+00:00",
            },
            error: null,
          },
          { data: { ok: false, reason: "agent_inactive", mandate_id: AGENT }, error: null },
        ],
      },
    );
    const grant = fakeGrant();
    expect(await resumeMacSessions()).toEqual({
      ok: true,
      resumed: 1,
      refused: 1,
      gateway: ["not_needed"],
    });
    // The bulk resume never creates a gateway key (no dialog to show its value in).
    expect(grant.createVirtualKey).not.toHaveBeenCalled();
    const calls = c.made.mandates?.[0]?.calls ?? [];
    expect(calls.filter((call) => call.method === "eq").map((call) => call.args)).toEqual([
      ["role", "mac_sessions"],
      ["status", "paused"],
    ]);
  });
});

describe("extendMandate", () => {
  const created = new Date(Date.now() - 10 * 86_400_000).toISOString();

  it("refuses past the 366-day rule and in the past, before writing", async () => {
    const c = client({
      mandates: {
        data: {
          id: MANDATE,
          status: "active",
          created_at: created,
          expires_at: created,
          gateway_key_id: null,
        },
        error: null,
      },
    });
    const tooFar = new Date(Date.parse(created) + 367 * 86_400_000).toISOString();
    expect(await extendMandate(MANDATE, tooFar)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("366") },
    });
    expect(await extendMandate(MANDATE, new Date(Date.now() - 60_000).toISOString())).toMatchObject(
      { ok: false },
    );
    expect(c.made.mandates?.every((q) => !q.calls.some((call) => call.method === "update"))).toBe(
      true,
    );
  });

  it("writes the new expiry and re-dates the gateway key", async () => {
    const target = new Date(Date.now() + 60 * 86_400_000).toISOString();
    const c = client({
      mandates: [
        {
          data: {
            id: MANDATE,
            status: "active",
            created_at: created,
            expires_at: created,
            gateway_key_id: "vk-1",
          },
          error: null,
        },
        { data: { expires_at: target }, error: null },
      ],
    });
    runGatewayStep.mockResolvedValue("done");
    expect(await extendMandate(MANDATE, target)).toEqual({
      ok: true,
      expiresAt: target,
      gateway: "done",
    });
    expect(c.made.mandates?.[1]?.calls.find((call) => call.method === "update")?.args[0]).toEqual({
      expires_at: target,
    });
  });

  it("an active api mandate without a gateway key gets one with the new expiry (repair)", async () => {
    const target = new Date(Date.now() + 60 * 86_400_000).toISOString();
    const grant = fakeGrant();
    client(
      {
        mandates: [
          {
            data: {
              id: MANDATE,
              status: "active",
              meter: "api",
              created_at: created,
              expires_at: created,
              gateway_key_id: null,
            },
            error: null,
          },
          { data: { expires_at: target }, error: null },
          { data: { ...API_ROW, expires_at: target }, error: null },
        ],
        gateway_priced_models: { data: PRICED_ROWS, error: null },
      },
      { mandate_bind_gateway_key: BOUND },
    );
    expect(await extendMandate(MANDATE, target)).toEqual({
      ok: true,
      expiresAt: target,
      gateway: "done",
      gatewayKey: { id: VK_ID, value: VK_VALUE },
    });
    expect((grant.createVirtualKey.mock.calls[0]?.[0] as { expires_at: string }).expires_at).toBe(
      target,
    );
    expect(grant.setVirtualKeyExpiry).not.toHaveBeenCalled();
    expect(runGatewayStep).not.toHaveBeenCalled();
  });

  it("never extends a revoked mandate", async () => {
    client({
      mandates: {
        data: {
          id: MANDATE,
          status: "revoked",
          created_at: created,
          expires_at: created,
          gateway_key_id: null,
        },
        error: null,
      },
    });
    expect(
      await extendMandate(MANDATE, new Date(Date.now() + 86_400_000).toISOString()),
    ).toMatchObject({ ok: false });
  });
});

describe("resolveSentinelEvent", () => {
  it("calls the audited RPC; already resolved is not an error; unknown is not_found", async () => {
    const c = client(
      {},
      {
        sentinel_event_resolve: [
          {
            data: {
              ok: true,
              changed: true,
              event_id: 7,
              resolved_at: "2026-11-10T19:30:00+00:00",
            },
            error: null,
          },
          { data: { ok: false, reason: "not_found", event_id: 8 }, error: null },
        ],
      },
    );
    expect(await resolveSentinelEvent(7, "visto")).toEqual({ ok: true, changed: true });
    expect(c.rpc).toHaveBeenCalledWith("sentinel_event_resolve", {
      p_event_id: 7,
      p_note: "visto",
    });
    expect(await resolveSentinelEvent(8)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(await resolveSentinelEvent(-1)).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
  });
});

/* -------------------------------------------------------------------------- */
/* "Editar orçamento"                                                         */
/* -------------------------------------------------------------------------- */

describe("setMandateBudget", () => {
  const BUDGET = { eurPerDay: 2.5, eurPerMonth: 60, tokensPerMinute: 150_000 };
  const figures = (day: number | null, month: number | null, tpm: number | null) => ({
    eur_per_day: day,
    eur_per_month: month,
    tokens_per_minute: tpm,
  });
  /** mandate_set_budget's answer (086). */
  const setOk = (over: Record<string, unknown> = {}) => ({
    data: {
      ok: true,
      changed: true,
      mandate_id: MANDATE,
      agent_id: AGENT,
      status: "paused",
      meter: "api",
      gateway_key_id: VK_ID,
      eur_per_run: 1,
      old: figures(1, 50, 200_000),
      new: figures(2.5, 60, 150_000),
      ...over,
    },
    error: null,
  });

  /** The real grant over a fetch spy, run by the real runGatewayStep: the request is the real one. */
  function realGateway(status = 200) {
    const fetchSpy = vi.fn(
      async (_url: URL | RequestInfo, _init?: RequestInit) =>
        new Response('{"message":"Virtual key updated successfully"}', { status }),
    );
    const grant = realGrant.createGatewayGrant(
      { baseUrl: "http://torrelume-llm:8080", user: "admin", password: "test-password" },
      fetchSpy as unknown as typeof fetch,
    );
    const enable = vi.spyOn(grant, "enableVirtualKey");
    runGatewayStep.mockImplementation(
      (id: string | null, step: Parameters<typeof realGrant.runGatewayStep>[1]) =>
        realGrant.runGatewayStep(id, step, grant),
    );
    return { fetchSpy, enable };
  }

  it("refuses bad figures with a sentence before any request", async () => {
    for (const bad of [
      { ...BUDGET, eurPerDay: -1 },
      { ...BUDGET, eurPerDay: 1.00005 },
      { ...BUDGET, eurPerMonth: Number.NaN },
      { ...BUDGET, eurPerMonth: Number.POSITIVE_INFINITY },
      { ...BUDGET, eurPerDay: null, eurPerMonth: null },
      { ...BUDGET, eurPerDay: 80, eurPerMonth: 60 },
      { ...BUDGET, tokensPerMinute: 0 },
      { ...BUDGET, tokensPerMinute: 1.5 },
      { ...BUDGET, note: "x".repeat(501) },
    ]) {
      const result = await setMandateBudget(MANDATE, bad);
      expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    }
    expect(await setMandateBudget("not-a-uuid", BUDGET)).toMatchObject({ ok: false });
    expect(createClient).not.toHaveBeenCalled();
    expect(runGatewayStep).not.toHaveBeenCalled();
  });

  it("calls the RPC on Alex's session, then PUTs the stored figures on the key: the exact body", async () => {
    const c = client({}, { mandate_set_budget: setOk() });
    const { fetchSpy, enable } = realGateway();
    const result = await setMandateBudget(MANDATE, { ...BUDGET, note: " fim de sprint " });
    expect(result).toEqual({
      ok: true,
      changed: true,
      status: "paused",
      budget: { eurPerDay: 2.5, eurPerMonth: 60, tokensPerMinute: 150_000 },
      gateway: "done",
    });
    expect(c.rpc).toHaveBeenCalledWith("mandate_set_budget", {
      p_mandate_id: MANDATE,
      p_eur_per_day: 2.5,
      p_eur_per_month: 60,
      p_tokens_per_minute: 150_000,
      p_note: "fim de sprint",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(String(url)).toBe(`http://torrelume-llm:8080/api/governance/virtual-keys/${VK_ID}`);
    expect(init?.method).toBe("PUT");
    expect(init?.body).toBe(
      '{"budgets":[{"max_limit":2.5,"reset_duration":"1d"},{"max_limit":60,"reset_duration":"1M"}],' +
        '"rate_limit":{"token_max_limit":150000,"token_reset_duration":"1m"}}',
    );
    // Database first, gateway second.
    expect(callOrder(c.rpc, "mandate_set_budget")).toBeLessThan(order(fetchSpy));
    // A paused mandate stays paused: no resume, no enable, nothing about is_active.
    expect(c.rpc).not.toHaveBeenCalledWith("mandate_resume", expect.anything());
    expect(enable).not.toHaveBeenCalled();
    expect(String(init?.body)).not.toContain("is_active");
    expect(revalidatePath).toHaveBeenCalledWith("/sentinela");
  });

  it("sends the figures the database stored, and null for a cap that is not set", async () => {
    const c = client(
      {},
      { mandate_set_budget: setOk({ status: "active", new: figures(null, 40, 1000) }) },
    );
    const { fetchSpy } = realGateway();
    const result = await setMandateBudget(MANDATE, {
      eurPerDay: null,
      eurPerMonth: 40,
      tokensPerMinute: 1000,
    });
    expect(result).toMatchObject({ ok: true, status: "active", gateway: "done" });
    expect(c.rpc).toHaveBeenCalledWith("mandate_set_budget", {
      p_mandate_id: MANDATE,
      p_eur_per_day: null,
      p_eur_per_month: 40,
      p_tokens_per_minute: 1000,
    });
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toEqual({
      budgets: [{ max_limit: 40, reset_duration: "1M" }],
      rate_limit: { token_max_limit: 1000, token_reset_duration: "1m" },
    });
  });

  it("a gateway failure is reported and the database change is kept (nothing undone)", async () => {
    const c = client({}, { mandate_set_budget: setOk() });
    const { fetchSpy } = realGateway(500);
    const result = await setMandateBudget(MANDATE, BUDGET);
    expect(result).toEqual({
      ok: true,
      changed: true,
      status: "paused",
      budget: { eurPerDay: 2.5, eurPerMonth: 60, tokensPerMinute: 150_000 },
      gateway: "failed",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // One RPC, no second call putting the old figures back.
    expect(c.rpc).toHaveBeenCalledTimes(1);
    expect(c.from).not.toHaveBeenCalled();
  });

  it("the same figures again still sync the gateway (a repeat save repairs a failed PUT)", async () => {
    client({}, { mandate_set_budget: setOk({ changed: false, old: figures(2.5, 60, 150_000) }) });
    const { fetchSpy } = realGateway();
    expect(await setMandateBudget(MANDATE, BUDGET)).toMatchObject({
      ok: true,
      changed: false,
      gateway: "done",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("no gateway key or no gateway installed: the step says so", async () => {
    client({}, { mandate_set_budget: setOk({ gateway_key_id: null }) });
    realGateway();
    expect(await setMandateBudget(MANDATE, BUDGET)).toMatchObject({ gateway: "not_needed" });
    client({}, { mandate_set_budget: setOk() });
    runGatewayStep.mockImplementation(
      (id: string | null, step: Parameters<typeof realGrant.runGatewayStep>[1]) =>
        realGrant.runGatewayStep(id, step, null),
    );
    expect(await setMandateBudget(MANDATE, BUDGET)).toMatchObject({ gateway: "not_configured" });
  });

  it("turns a refusal into a sentence and never touches the gateway", async () => {
    client(
      {},
      {
        mandate_set_budget: [
          { data: { ok: false, reason: "budget_order", mandate_id: MANDATE }, error: null },
          { data: { ok: false, reason: "not_found", mandate_id: MANDATE }, error: null },
          { data: null, error: { message: "permission denied", code: "42501" } },
          { data: { ok: true }, error: null },
        ],
      },
    );
    expect(await setMandateBudget(MANDATE, BUDGET)).toEqual({
      ok: false,
      error: {
        code: "validation_failed",
        message:
          "Os limites têm de seguir a ordem por execução ≤ por dia ≤ por mês (o limite por execução não muda aqui).",
      },
    });
    expect(await setMandateBudget(MANDATE, BUDGET)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(await setMandateBudget(MANDATE, BUDGET)).toMatchObject({
      ok: false,
      error: { code: "internal_error", message: "Não foi possível guardar o orçamento." },
    });
    expect(await setMandateBudget(MANDATE, BUDGET)).toMatchObject({
      ok: false,
      error: { code: "internal_error" },
    });
    expect(runGatewayStep).not.toHaveBeenCalled();
  });
});
