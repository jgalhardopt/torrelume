/**
 * @vitest-environment node
 *
 * The reconciler and the ledger puller against a mocked Bifrost admin API. The mock
 * behaves like Bifrost v2.4: every key in a list or PUT response carries its plaintext
 * `value`. The tests capture every log line, heartbeat and return value and check that no value
 * ever comes out ("never log Bifrost admin responses").
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createBifrostAdmin, pickLogRow, type BifrostAdmin, type VirtualKeyInfo } from "./bifrost";
import {
  classifyOutcome,
  ledgerHeartbeatDetail,
  ledgerStateFrom,
  mapLogRow,
  pullOnce,
  passStart,
  timestampNs,
  type LedgerDeps,
  type LedgerState,
  type UsageRecord,
} from "./ledger";
import {
  budgetsOffMandate,
  limitsAboveMandate,
  planReconcile,
  runReconcile,
  widerThanMandate,
  type GatewayMandate,
  type ReconcileDeps,
} from "./reconcile";
import { handleGatewayReconcileCron } from "./reconcile-cron";
import { DEFAULT_SENTINEL_CONFIG } from "./config";
import { evaluate } from "./rules";
import { NOW, snapshot } from "./test-fixtures";
import { boundedDetail } from "./pg-store";

const SECRET_PREFIX = "sk-bf-PLAINTEXT-";
const ADMIN = {
  baseUrl: "http://torrelume-llm:8080",
  user: "torrelume-admin",
  password: "admin-pass-XYZ",
};

const M_ACTIVE = "11111111-0000-4000-8000-0000000000a1";
const M_PAUSED = "11111111-0000-4000-8000-0000000000a2";
const M_REVOKED = "11111111-0000-4000-8000-0000000000a3";
const M_EXPIRED = "11111111-0000-4000-8000-0000000000a4";
const M_SUB = "11111111-0000-4000-8000-0000000000a5";
const M_GONE = "11111111-0000-4000-8000-0000000000a6";

const future = "2026-12-01T00:00:00.000Z";

function gm(overrides: Partial<GatewayMandate> & { id: string }): GatewayMandate {
  return {
    status: "active",
    meter: "api",
    expiresAt: future,
    allowedModels: ["deepseek-v4-flash", "deepseek-v4-pro"],
    eurPerDay: 5,
    eurPerMonth: 50,
    tokensPerMinute: 200_000,
    gatewayKeyId: null,
    ...overrides,
  };
}

interface MockKey {
  id: string;
  name: string;
  is_active: boolean;
  expires_at: string | null;
  provider_configs: { provider: string; allowed_models: string[]; key_ids?: string[] }[];
  budgets: {
    max_limit: number;
    reset_duration: string;
    current_usage?: number;
    last_reset?: string;
  }[];
  rate_limit: { token_max_limit: number; token_reset_duration: string } | null;
}

function mockKey(id: string, overrides: Partial<MockKey> = {}): MockKey {
  return {
    id,
    name: `m-${id}`,
    is_active: true,
    expires_at: "2026-11-30T00:00:00Z",
    provider_configs: [
      { provider: "deepseek", allowed_models: ["deepseek-v4-flash"], key_ids: ["*"] },
    ],
    budgets: [
      { max_limit: 5, reset_duration: "1d" },
      { max_limit: 50, reset_duration: "1M" },
    ],
    rate_limit: { token_max_limit: 200_000, token_reset_duration: "1m" },
    ...overrides,
  };
}

/** A fetch that answers like Bifrost's admin API, holding keys and log rows in memory. */
function mockBifrost(initial: MockKey[], logs: unknown[] = [], extraRaw: unknown[] = []) {
  const keys = new Map(initial.map((k) => [k.id, structuredClone(k)]));
  const calls: { method: string; path: string; auth: string | null; body: string | null }[] = [];
  let down = false;
  let authOk = true;
  const withValue = (k: MockKey) => ({ ...k, value: `${SECRET_PREFIX}${k.id}`, value_hash: "h" });

  const fetchImpl = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    calls.push({
      method,
      path: url.pathname + url.search,
      auth: headers.get("authorization"),
      body: (init?.body as string) ?? null,
    });
    if (down) throw new TypeError("fetch failed");
    if (!authOk)
      return new Response(`{"error":"unauthorized","hint":"${SECRET_PREFIX}leak"}`, {
        status: 401,
      });
    const keyMatch = /^\/api\/governance\/virtual-keys\/([^/]+)$/.exec(url.pathname);
    if (method === "GET" && url.pathname === "/api/governance/virtual-keys") {
      const all = [...[...keys.values()].map(withValue), ...extraRaw];
      const limit = Number(url.searchParams.get("limit") ?? all.length);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      // Bifrost v2.4.0's shape: `count` = this page's length, `total_count` = all,
      // and `virtual_keys` is null (a nil Go slice) when there is no key at all.
      const slice = all.slice(offset, offset + limit);
      return Response.json({
        count: slice.length,
        limit,
        offset,
        total_count: all.length,
        virtual_keys: all.length === 0 ? null : slice,
      });
    }
    if (keyMatch) {
      const key = keys.get(decodeURIComponent(keyMatch[1] ?? ""));
      if (!key) return Response.json({ error: "not found" }, { status: 404 });
      if (method === "PUT") {
        Object.assign(key, JSON.parse(String(init?.body)));
        return Response.json({ message: "updated", virtual_key: withValue(key) });
      }
      if (method === "DELETE") {
        keys.delete(key.id);
        return Response.json({ message: "deleted", virtual_key: withValue(key) });
      }
    }
    if (url.pathname === "/api/logs") {
      const offset = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit"));
      return Response.json({
        logs: logs.slice(offset, offset + limit),
        pagination: { total_count: logs.length },
      });
    }
    if (url.pathname === "/api/logs/dropped") return Response.json({ dropped_requests: 0 });
    if (url.pathname === "/api/rss/settings") return Response.json({ enabled: false });
    return new Response("not found", { status: 404 });
  });

  return {
    keys,
    calls,
    fetch: fetchImpl as unknown as typeof fetch,
    setDown: (value: boolean) => (down = value),
    setAuth: (value: boolean) => (authOk = value),
  };
}

/** Collects everything the code under test lets out: log lines, heartbeats, results. */
function sink() {
  const out: unknown[] = [];
  return {
    out,
    log: (event: string, fields: Record<string, unknown>) => out.push({ event, ...fields }),
    has: (needle: string) => JSON.stringify(out).includes(needle),
  };
}

/* -------------------------------------------------------------------------- */
/* reconcile: the plan                                                        */
/* -------------------------------------------------------------------------- */

const info = (k: MockKey): VirtualKeyInfo => ({
  id: k.id,
  name: k.name,
  isActive: k.is_active,
  expiresAt: k.expires_at,
  providers: k.provider_configs.map((p) => ({
    provider: p.provider,
    allowedModels: p.allowed_models,
    keyIds: p.key_ids ?? null,
  })),
  budgets: k.budgets.map((b) => ({
    maxLimit: b.max_limit,
    resetDuration: b.reset_duration,
    currentUsage: b.current_usage ?? null,
    lastReset: b.last_reset ?? null,
  })),
  tokenMaxLimit: k.rate_limit?.token_max_limit ?? null,
});

describe("planReconcile", () => {
  it("disables paused, deletes revoked and expired, disables orphans; leaves a good key alone", () => {
    const mandates = [
      gm({ id: M_ACTIVE, gatewayKeyId: "vk-active" }),
      gm({ id: M_PAUSED, status: "paused", gatewayKeyId: "vk-paused" }),
      gm({ id: M_REVOKED, status: "revoked", gatewayKeyId: "vk-revoked" }),
      gm({
        id: M_EXPIRED,
        status: "active",
        expiresAt: "2026-11-01T00:00:00Z",
        gatewayKeyId: "vk-expired",
      }),
    ];
    const keys = ["vk-active", "vk-paused", "vk-revoked", "vk-expired", "vk-orphan"].map((id) =>
      info(mockKey(id)),
    );
    const plan = planReconcile(mandates, keys, NOW);
    expect(plan.actions.map((a) => [a.kind, a.keyId, a.why])).toEqual([
      ["disable", "vk-paused", "paused"],
      ["delete", "vk-revoked", "revoked"],
      ["delete", "vk-expired", "expired"],
      ["disable", "vk-orphan", "orphan"],
    ]);
    expect(plan.drift).toEqual([{ kind: "orphan_key", key_id: "vk-orphan" }]);
  });

  it("never enables: an active mandate with an inactive key is drift, not an action", () => {
    const plan = planReconcile(
      [gm({ id: M_ACTIVE, gatewayKeyId: "vk-active" })],
      [info(mockKey("vk-active", { is_active: false }))],
      NOW,
    );
    expect(plan.actions).toEqual([]);
    expect(plan.drift).toEqual([
      { kind: "key_inactive", key_id: "vk-active", mandate_id: M_ACTIVE },
    ]);
  });

  it("a key wider than its mandate is disabled and flagged", () => {
    const m = gm({ id: M_ACTIVE, gatewayKeyId: "vk-active" });
    const wildcard = info(
      mockKey("vk-active", {
        provider_configs: [{ provider: "openrouter", allowed_models: ["*"], key_ids: ["*"] }],
      }),
    );
    expect(widerThanMandate(wildcard, m)).toEqual(["wildcard_model"]);
    expect(
      widerThanMandate(info(mockKey("vk-x", { expires_at: "2027-06-01T00:00:00Z" })), m),
    ).toEqual(["expires_after_mandate"]);
    expect(widerThanMandate(info(mockKey("vk-x", { provider_configs: [] })), m)).toContain(
      "no_provider_restriction",
    );
    const plan = planReconcile([m], [wildcard], NOW);
    expect(plan.actions).toEqual([
      { kind: "disable", keyId: "vk-active", mandateId: M_ACTIVE, why: "wider" },
    ]);
    expect(plan.drift[0]).toMatchObject({ kind: "key_wider", problems: ["wildcard_model"] });
  });

  it("a subscription key that may use a provider key is wider", () => {
    const m = gm({
      id: M_SUB,
      meter: "subscription",
      allowedModels: ["claude-opus-5-5"],
      gatewayKeyId: "vk-sub",
    });
    const key = info(
      mockKey("vk-sub", {
        provider_configs: [
          { provider: "anthropic", allowed_models: ["claude-opus-5-5"], key_ids: ["*"] },
        ],
      }),
    );
    expect(widerThanMandate(key, m)).toEqual(["subscription_key_ids"]);
    const ok = info(
      mockKey("vk-sub", {
        provider_configs: [
          { provider: "anthropic", allowed_models: ["claude-opus-5-5"], key_ids: [] },
        ],
      }),
    );
    expect(widerThanMandate(ok, m)).toEqual([]);
  });

  it("tokens/min above the mandate are flagged only, and a missing key is reported", () => {
    const m = gm({ id: M_ACTIVE, gatewayKeyId: "vk-active", tokensPerMinute: 100_000 });
    expect(limitsAboveMandate(info(mockKey("vk-active")), m)).toEqual(["tokens_per_minute"]);
    const plan = planReconcile(
      [m, gm({ id: M_GONE, gatewayKeyId: "vk-gone" })],
      [info(mockKey("vk-active"))],
      NOW,
    );
    expect(plan.actions).toEqual([]);
    expect(plan.drift).toEqual([
      {
        kind: "key_mismatch",
        key_id: "vk-active",
        mandate_id: M_ACTIVE,
        problems: ["tokens_per_minute"],
      },
      { kind: "key_missing", mandate_id: M_GONE },
    ]);
  });

  it("models may be named with or without the provider prefix", () => {
    const m = gm({
      id: M_ACTIVE,
      gatewayKeyId: "k",
      allowedModels: ["openrouter/deepseek/deepseek-v4.1-flash"],
    });
    const key = info(
      mockKey("k", {
        provider_configs: [
          { provider: "openrouter", allowed_models: ["deepseek/deepseek-v4.1-flash"] },
        ],
      }),
    );
    expect(widerThanMandate(key, m)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Budgets fail closed                                                        */
/* -------------------------------------------------------------------------- */

describe("planReconcile: a key without its mandate's € budgets is disabled", () => {
  const bound = (overrides: Partial<GatewayMandate> = {}) =>
    gm({ id: M_ACTIVE, gatewayKeyId: "vk-active", ...overrides });
  const keyWith = (budgets: MockKey["budgets"], overrides: Partial<MockKey> = {}) =>
    info(mockKey("vk-active", { budgets, ...overrides }));
  const DAY = { max_limit: 5, reset_duration: "1d" };
  const MONTH = { max_limit: 50, reset_duration: "1M" };

  it("a missing day budget: disabled, critical drift", () => {
    const plan = planReconcile([bound()], [keyWith([MONTH])], NOW);
    expect(plan.actions).toEqual([
      { kind: "disable", keyId: "vk-active", mandateId: M_ACTIVE, why: "budget" },
    ]);
    expect(plan.drift).toEqual([
      {
        kind: "key_budget",
        key_id: "vk-active",
        mandate_id: M_ACTIVE,
        problems: ["day_budget_missing"],
      },
    ]);
    const findings = evaluate(
      snapshot({
        heartbeats: [
          {
            service: "reconciler",
            beatAt: NOW.toISOString(),
            detail: { ok: true, drift: plan.drift },
          },
        ],
      }),
      DEFAULT_SENTINEL_CONFIG,
    ).findings.filter((f) => f.rule.startsWith("gateway."));
    expect(findings.map((f) => [f.rule, f.severity, f.detail.problems])).toEqual([
      ["gateway.key_budget", "critical", ["day_budget_missing"]],
    ]);
  });

  it("a wrong month budget, higher or lower, is disabled; so are two of the same period", () => {
    for (const month of [50.01, 49.99, 500, 0]) {
      const plan = planReconcile(
        [bound()],
        [keyWith([DAY, { max_limit: month, reset_duration: "1M" }])],
        NOW,
      );
      expect(plan.actions).toEqual([
        { kind: "disable", keyId: "vk-active", mandateId: M_ACTIVE, why: "budget" },
      ]);
      expect(plan.drift).toEqual([
        {
          kind: "key_budget",
          key_id: "vk-active",
          mandate_id: M_ACTIVE,
          problems: ["month_budget_mismatch"],
        },
      ]);
    }
    expect(budgetsOffMandate(keyWith([DAY, MONTH, { ...MONTH, max_limit: 500 }]), bound())).toEqual(
      ["month_budget_mismatch"],
    );
    // a lower-case "1m" is one minute, not one month: the month budget is missing
    expect(budgetsOffMandate(keyWith([DAY, { ...MONTH, reset_duration: "1m" }]), bound())).toEqual([
      "month_budget_missing",
    ]);
    // no budget at all, and a budget the mandate does not set
    expect(budgetsOffMandate(keyWith([]), bound())).toEqual([
      "day_budget_missing",
      "month_budget_missing",
    ]);
    expect(budgetsOffMandate(keyWith([DAY, MONTH]), bound({ eurPerDay: null }))).toEqual([
      "day_budget_unexpected",
    ]);
  });

  it("matching budgets are left alone, float noise included; other resets are not compared", () => {
    const m = bound({ eurPerDay: 0.1 + 0.2, eurPerMonth: 12.34 });
    for (const budgets of [
      [
        { max_limit: 0.3, reset_duration: "1d" },
        { max_limit: 12.34, reset_duration: "1M" },
      ],
      [
        { max_limit: 0.3000000004, reset_duration: "1D" },
        { max_limit: 12.3400001, reset_duration: "1M" },
        { max_limit: 1, reset_duration: "1Y" },
      ],
    ]) {
      expect(budgetsOffMandate(keyWith(budgets), m)).toEqual([]);
      expect(planReconcile([m], [keyWith(budgets)], NOW)).toEqual({ actions: [], drift: [] });
    }
    expect(
      budgetsOffMandate(
        keyWith([
          { max_limit: 0.300002, reset_duration: "1d" },
          { max_limit: 12.34, reset_duration: "1M" },
        ]),
        m,
      ),
    ).toEqual(["day_budget_mismatch"]);
    // a numeric string from the database still compares; the subscription meter has no budgets
    expect(
      budgetsOffMandate(keyWith([DAY, MONTH]), bound({ eurPerDay: "5.00" as unknown as number })),
    ).toEqual([]);
    expect(
      budgetsOffMandate(
        keyWith([]),
        bound({ meter: "subscription", eurPerDay: null, eurPerMonth: null }),
      ),
    ).toEqual([]);
  });

  it("an already-disabled key is reported, never re-enabled and not disabled again", () => {
    const plan = planReconcile([bound()], [keyWith([DAY], { is_active: false })], NOW);
    expect(plan.actions).toEqual([]);
    expect(plan.drift).toEqual([
      {
        kind: "key_budget",
        key_id: "vk-active",
        mandate_id: M_ACTIVE,
        problems: ["month_budget_missing"],
      },
    ]);
  });

  it("a key pending its bind with wrong budgets is disabled too", () => {
    const M_NEW = "11111111-0000-4000-8000-0000000000b2";
    const pending = info({
      ...mockKey("vk-new", { budgets: [{ max_limit: 9, reset_duration: "1d" }, MONTH] }),
      name: `m-${M_NEW}`,
    });
    const plan = planReconcile([gm({ id: M_NEW, gatewayKeyId: null })], [pending], NOW);
    expect(plan.actions).toEqual([
      { kind: "disable", keyId: "vk-new", mandateId: M_NEW, why: "budget" },
    ]);
    expect(plan.drift).toEqual([
      {
        kind: "key_budget",
        key_id: "vk-new",
        mandate_id: M_NEW,
        problems: ["day_budget_mismatch"],
      },
    ]);
  });

  it("runs against the mocked admin API: one disable PUT, nothing that enables", async () => {
    const bifrost = mockBifrost([mockKey("vk-active", { budgets: [MONTH] }), mockKey("vk-ok")]);
    const heartbeats: Record<string, unknown>[] = [];
    const outcome = await runReconcile({
      admin: createBifrostAdmin(ADMIN, bifrost.fetch),
      loadMandates: async () => [bound(), gm({ id: M_PAUSED, gatewayKeyId: "vk-ok" })],
      previousDetail: async () => null,
      ledgerSpendSince: async () => 0,
      heartbeat: async (detail) => void heartbeats.push(detail),
      now: () => NOW,
      log: () => undefined,
    });
    expect(outcome).toMatchObject({ disabled: 1, deleted: 0, failed: 0, drift: 1 });
    expect(bifrost.keys.get("vk-active")?.is_active).toBe(false);
    expect(bifrost.keys.get("vk-ok")?.is_active).toBe(true);
    expect(
      bifrost.calls.filter((c) => c.method !== "GET").map((c) => [c.method, c.path, c.body]),
    ).toEqual([["PUT", "/api/governance/virtual-keys/vk-active", '{"is_active":false}']]);
    expect(heartbeats[0]?.drift).toEqual([
      {
        kind: "key_budget",
        key_id: "vk-active",
        mandate_id: M_ACTIVE,
        problems: ["day_budget_missing"],
      },
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* The app creates a key, then binds its id                                   */
/* -------------------------------------------------------------------------- */

describe("planReconcile: a key created a moment ago and not bound yet", () => {
  const M_NEW = "11111111-0000-4000-8000-0000000000b1";
  const pendingKey = (overrides: Partial<MockKey> = {}, name = `m-${M_NEW}`) =>
    info({ ...mockKey("vk-new", overrides), name });

  it("is not an orphan while its mandate is an active api mandate with no key bound", () => {
    const unbound = gm({ id: M_NEW, gatewayKeyId: null });
    for (const key of [pendingKey(), pendingKey({}, `m-${M_NEW}-mh9x2k`)]) {
      expect(planReconcile([unbound], [key], NOW)).toEqual({ actions: [], drift: [] });
    }
  });

  it("is an orphan once the mandate is not that any more (bound elsewhere, paused, revoked, expired, subscription)", () => {
    for (const mandate of [
      gm({ id: M_NEW, gatewayKeyId: "vk-other" }),
      gm({ id: M_NEW, status: "paused" }),
      gm({ id: M_NEW, status: "revoked" }),
      gm({ id: M_NEW, status: "expired" }),
      gm({ id: M_NEW, expiresAt: "2026-11-01T00:00:00Z" }),
      gm({ id: M_NEW, meter: "subscription", eurPerDay: null, eurPerMonth: null }),
    ]) {
      const plan = planReconcile([mandate], [pendingKey()], NOW);
      expect(plan.actions).toContainEqual({
        kind: "disable",
        keyId: "vk-new",
        mandateId: null,
        why: "orphan",
      });
      expect(plan.drift).toContainEqual({ kind: "orphan_key", key_id: "vk-new" });
    }
  });

  it("a name that points at no loaded mandate, or is not m-<uuid>, is an orphan as before", () => {
    const unbound = gm({ id: M_NEW, gatewayKeyId: null });
    for (const name of [
      `m-${M_ACTIVE}`,
      `x-${M_NEW}`,
      `m-${M_NEW.toUpperCase()}`,
      `m-${M_NEW}-`,
      `m-${M_NEW}/x`,
      `m-${M_NEW}-${"a".repeat(17)}`,
    ]) {
      expect(planReconcile([unbound], [pendingKey({}, name)], NOW).actions).toEqual([
        { kind: "disable", keyId: "vk-new", mandateId: null, why: "orphan" },
      ]);
    }
  });

  it("is still never wider than its mandate: a wildcard pending key is disabled and flagged", () => {
    const plan = planReconcile(
      [gm({ id: M_NEW, gatewayKeyId: null })],
      [
        pendingKey({
          provider_configs: [{ provider: "openrouter", allowed_models: ["*"], key_ids: ["*"] }],
        }),
      ],
      NOW,
    );
    expect(plan.actions).toEqual([
      { kind: "disable", keyId: "vk-new", mandateId: M_NEW, why: "wider" },
    ]);
    expect(plan.drift).toEqual([
      { kind: "key_wider", key_id: "vk-new", mandate_id: M_NEW, problems: ["wildcard_model"] },
    ]);
  });

  it("the app's loader reads the unbound active api mandates too (deps.ts)", async () => {
    const calls: { method: string; args: unknown[] }[] = [];
    const q: Record<string, unknown> = {};
    for (const method of ["from", "select", "not", "or"]) {
      q[method] = (...args: unknown[]) => {
        calls.push({ method, args });
        return q;
      };
    }
    q.then = (resolve: (value: unknown) => unknown) =>
      Promise.resolve({ data: [], error: null }).then(resolve);
    const { createReconcileDeps } = await import("./deps");
    await createReconcileDeps(q as never).loadMandates();
    expect(calls.filter((c) => c.method === "or").map((c) => c.args)).toEqual([
      ["gateway_key_id.not.is.null,and(meter.eq.api,status.eq.active)"],
    ]);
    expect(calls.some((c) => c.method === "not")).toBe(false);
  });

  it("a run in the middle of create → bind sends nothing; the next one after the bind neither", async () => {
    const bifrost = mockBifrost([{ ...mockKey("vk-new"), name: `m-${M_NEW}` }]);
    const admin = createBifrostAdmin(ADMIN, bifrost.fetch);
    const run = (gatewayKeyId: string | null) =>
      runReconcile({
        admin,
        loadMandates: async () => [gm({ id: M_NEW, gatewayKeyId })],
        previousDetail: async () => null,
        ledgerSpendSince: async () => 0,
        heartbeat: async () => undefined,
        now: () => NOW,
        log: () => undefined,
      });
    expect(await run(null)).toMatchObject({ disabled: 0, deleted: 0, drift: 0 });
    expect(await run("vk-new")).toMatchObject({ disabled: 0, deleted: 0, drift: 0 });
    expect(bifrost.calls.filter((c) => c.method !== "GET")).toEqual([]);
    expect(bifrost.keys.get("vk-new")?.is_active).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* reconcile: a run against the mocked admin API                              */
/* -------------------------------------------------------------------------- */

describe("runReconcile against the mocked Bifrost admin API", () => {
  let heartbeats: Record<string, unknown>[];
  let logs: ReturnType<typeof sink>;
  let ledgerEur = 0;

  beforeEach(() => {
    heartbeats = [];
    logs = sink();
    ledgerEur = 0;
  });

  function deps(admin: BifrostAdmin | null, mandates: GatewayMandate[] | Error): ReconcileDeps {
    return {
      admin,
      loadMandates: async () => {
        if (mandates instanceof Error) throw mandates;
        return mandates;
      },
      previousDetail: async () =>
        heartbeats.at(-1) ?? { gateway_ok_at: "2026-11-12T11:00:00.000Z" },
      ledgerSpendSince: async () => ledgerEur,
      heartbeat: async (detail) => void heartbeats.push(detail),
      now: () => NOW,
      log: logs.log,
    };
  }

  it("enforces the database onto the gateway and never lets a key value out", async () => {
    const bifrost = mockBifrost([
      mockKey("vk-active"),
      mockKey("vk-paused"),
      mockKey("vk-revoked"),
      mockKey("vk-orphan"),
    ]);
    const admin = createBifrostAdmin(ADMIN, bifrost.fetch);
    const outcome = await runReconcile(
      deps(admin, [
        gm({ id: M_ACTIVE, gatewayKeyId: "vk-active" }),
        gm({ id: M_PAUSED, status: "paused", gatewayKeyId: "vk-paused" }),
        gm({ id: M_REVOKED, status: "revoked", gatewayKeyId: "vk-revoked" }),
      ]),
    );

    expect(outcome).toEqual({
      gateway: "ok",
      keys: 4,
      disabled: 2,
      deleted: 1,
      failed: 0,
      drift: 1,
    });
    expect(bifrost.keys.get("vk-paused")?.is_active).toBe(false);
    expect(bifrost.keys.get("vk-orphan")?.is_active).toBe(false);
    expect(bifrost.keys.get("vk-active")?.is_active).toBe(true);
    expect(bifrost.keys.has("vk-revoked")).toBe(false);
    // only disable / delete; never a body that enables anything
    const writes = bifrost.calls.filter((c) => c.method !== "GET");
    expect(writes.map((c) => [c.method, c.body])).toEqual([
      ["PUT", '{"is_active":false}'],
      ["DELETE", null],
      ["PUT", '{"is_active":false}'],
    ]);
    expect(
      bifrost.calls.every(
        (c) =>
          c.auth === `Basic ${Buffer.from("torrelume-admin:admin-pass-XYZ").toString("base64")}`,
      ),
    ).toBe(true);

    expect(heartbeats).toHaveLength(1);
    expect(heartbeats[0]).toMatchObject({
      gateway: "ok",
      gateway_ok_at: NOW.toISOString(),
      keys: 4,
      news_feed: false,
    });
    const everything = JSON.stringify({ outcome, heartbeats, logs: logs.out });
    expect(everything).not.toContain(SECRET_PREFIX);
    expect(everything).not.toContain("admin-pass-XYZ");
  });

  it("does nothing when the mandates cannot be read (no 'everything is an orphan')", async () => {
    const bifrost = mockBifrost([mockKey("vk-active")]);
    const outcome = await runReconcile(
      deps(createBifrostAdmin(ADMIN, bifrost.fetch), new Error("db down")),
    );
    expect(outcome.gateway).toBe("db_error");
    expect(bifrost.calls).toEqual([]);
    expect(heartbeats[0]).toMatchObject({
      ok: false,
      gateway: "db_error",
      gateway_ok_at: "2026-11-12T11:00:00.000Z",
    });
  });

  it("reports an unreachable gateway or refused credentials without the response body", async () => {
    const bifrost = mockBifrost([mockKey("vk-active")]);
    const admin = createBifrostAdmin(ADMIN, bifrost.fetch);
    bifrost.setDown(true);
    expect((await runReconcile(deps(admin, []))).gateway).toBe("unreachable");
    bifrost.setDown(false);
    bifrost.setAuth(false);
    expect((await runReconcile(deps(admin, []))).gateway).toBe("auth_failed");
    expect(heartbeats.map((h) => h.gateway)).toEqual(["unreachable", "auth_failed"]);
    expect(heartbeats[1]).toMatchObject({ gateway_ok_at: "2026-11-12T11:00:00.000Z" });
    expect(JSON.stringify({ heartbeats, logs: logs.out })).not.toContain(SECRET_PREFIX);
  });

  it("is a no-op that still beats when the gateway is not configured", async () => {
    expect((await runReconcile(deps(null, []))).gateway).toBe("not_configured");
    expect(heartbeats[0]).toMatchObject({ gateway: "not_configured" });
  });
});

describe("runReconcile: never drops a key, and compares the gateway with the ledger", () => {
  const heartbeats: Record<string, unknown>[] = [];
  let ledgerEur = 0;
  const deps = (admin: BifrostAdmin, mandates: GatewayMandate[], now = NOW): ReconcileDeps => ({
    admin,
    loadMandates: async () => mandates,
    previousDetail: async () => heartbeats.at(-1) ?? null,
    ledgerSpendSince: async () => ledgerEur,
    heartbeat: async (detail) => void heartbeats.push(detail),
    now: () => now,
    log: () => undefined,
  });
  beforeEach(() => {
    heartbeats.length = 0;
    ledgerEur = 0;
  });

  it("pages through a long key list (250 keys, 100 a page): every orphan is seen", async () => {
    const many = Array.from({ length: 250 }, (_, i) => mockKey(`vk-${i}`));
    const bifrost = mockBifrost(many);
    const outcome = await runReconcile(deps(createBifrostAdmin(ADMIN, bifrost.fetch), []));
    expect(outcome).toMatchObject({ keys: 250, disabled: 250 });
    expect(
      bifrost.calls.filter((c) => c.path.startsWith("/api/governance/virtual-keys?")).length,
    ).toBe(3);
  });

  it("a gateway with no key at all (virtual_keys: null) is ok and empty, not a bad response", async () => {
    const bifrost = mockBifrost([]);
    const list = await createBifrostAdmin(ADMIN, bifrost.fetch).listVirtualKeys();
    expect(list).toEqual({ keys: [], badIds: [], unparsed: 0, complete: true });
    const outcome = await runReconcile(deps(createBifrostAdmin(ADMIN, bifrost.fetch), []));
    expect(outcome).toMatchObject({ gateway: "ok", keys: 0, disabled: 0, failed: 0 });
    expect(heartbeats.at(-1)).toMatchObject({ ok: true, gateway: "ok" });
  });

  it("a non-empty page with virtual_keys null is still a bad response (fails closed)", async () => {
    const admin = createBifrostAdmin(ADMIN, async () =>
      Response.json({ count: 0, limit: 100, offset: 0, total_count: 3, virtual_keys: null }),
    );
    await expect(admin.listVirtualKeys()).rejects.toMatchObject({ kind: "bad_response" });
  });

  it("reports keys it cannot manage (bad id, unreadable) instead of dropping them", async () => {
    const bifrost = mockBifrost(
      [mockKey("vk-ok")],
      [],
      [
        { id: "bad id/../x", name: "weird", is_active: true },
        { name: "no id at all" },
        "not an object",
      ],
    );
    await runReconcile(deps(createBifrostAdmin(ADMIN, bifrost.fetch), []));
    const beat = heartbeats[0] as {
      ok: boolean;
      drift: { kind: string; key_id?: string; count?: number }[];
    };
    expect(beat.ok).toBe(false);
    expect(beat.drift.map((d) => d.kind)).toEqual(["orphan_key", "key_bad_id", "key_unparsed"]);
    expect(beat.drift[1]?.key_id).toBe("bad?id????x");
    expect(beat.drift[2]?.count).toBe(2);
  });

  it("reports a ledger gap only after it lasted 3 runs, and ignores a gap within €0.01 / 1 %", async () => {
    const budgeted = mockKey("vk-active", {
      budgets: [
        {
          max_limit: 5,
          reset_duration: "1d",
          current_usage: 0.5,
          last_reset: "2026-11-12T00:00:00Z",
        },
        {
          max_limit: 50,
          reset_duration: "1M",
          current_usage: 2.0,
          last_reset: "2026-11-01T00:00:00Z",
        },
      ],
    });
    const bifrost = mockBifrost([budgeted]);
    const admin = createBifrostAdmin(ADMIN, bifrost.fetch);
    const mandates = [gm({ id: M_ACTIVE, gatewayKeyId: "vk-active" })];
    ledgerEur = 1.5;
    for (let run = 1; run <= 3; run += 1) await runReconcile(deps(admin, mandates));
    const kinds = heartbeats.map((h) => (h.drift as { kind: string }[]).map((d) => d.kind));
    expect(kinds).toEqual([[], [], ["ledger_gap"]]);
    expect((heartbeats[2]?.drift as Record<string, unknown>[])[0]).toMatchObject({
      key_id: "vk-active",
      mandate_id: M_ACTIVE,
      gateway_eur: 2,
      ledger_eur: 1.5,
    });
    // within tolerance: the streak is reset
    ledgerEur = 1.995;
    await runReconcile(deps(admin, mandates));
    expect(heartbeats[3]?.ledger_gap_streak).toEqual({});
  });
});

describe("runReconcile: a check that cannot run fails closed", () => {
  const budgeted = () =>
    mockKey("vk-active", {
      budgets: [
        {
          max_limit: 5,
          reset_duration: "1d",
          current_usage: 0.5,
          last_reset: "2026-11-12T00:00:00Z",
        },
        {
          max_limit: 50,
          reset_duration: "1M",
          current_usage: 2.0,
          last_reset: "2026-11-01T00:00:00Z",
        },
      ],
    });
  const mandates = [gm({ id: M_ACTIVE, gatewayKeyId: "vk-active" })];

  function run(opts: {
    ledger?: () => Promise<number>;
    previous?: () => Promise<Record<string, unknown> | null>;
    fetch?: typeof fetch;
  }) {
    const heartbeats: Record<string, unknown>[] = [];
    const bifrost = mockBifrost([budgeted()]);
    const deps: ReconcileDeps = {
      admin: createBifrostAdmin(ADMIN, opts.fetch ?? bifrost.fetch),
      loadMandates: async () => mandates,
      previousDetail: opts.previous ?? (async () => ({ ledger_gap_streak: { "vk-active": 2 } })),
      ledgerSpendSince: opts.ledger ?? (async () => 2.0),
      heartbeat: async (detail) => void heartbeats.push(detail),
      now: () => NOW,
      log: () => undefined,
    };
    return runReconcile(deps).then(() => heartbeats[0] as Record<string, unknown>);
  }
  const eventsFrom = (beat: Record<string, unknown>) =>
    evaluate(
      snapshot({
        mandates: [],
        heartbeats: [
          { service: "reconciler", beatAt: NOW.toISOString(), detail: beat },
          {
            service: "ledger_puller",
            beatAt: NOW.toISOString(),
            detail: { gateway: "ok", gateway_ok_at: NOW.toISOString() },
          },
        ],
      }),
      DEFAULT_SENTINEL_CONFIG,
    ).findings;

  it("a throwing ledger read: drift, ok:false, the streak kept, and an hourly alert event", async () => {
    const beat = await run({
      ledger: async () => {
        throw new Error("supabase: permission denied for function ledger_spend_since");
      },
    });
    expect(beat.ok).toBe(false);
    expect(beat.ledger_read_failures).toBe(1);
    expect(beat.drift).toEqual([
      { kind: "ledger_gap_unchecked", key_id: "vk-active", mandate_id: M_ACTIVE },
    ]);
    expect(beat.ledger_gap_streak).toEqual({ "vk-active": 2 }); // carried forward, not reset
    const [event] = eventsFrom(beat);
    expect(event).toMatchObject({
      rule: "gateway.ledger_gap_unchecked",
      severity: "alert",
      pause: null,
    });
    expect(event?.dedupe).toBe("gateway.ledger_gap_unchecked:vk-active:2026-11-12T11");
    expect(JSON.stringify(beat)).not.toContain("permission denied");
  });

  it("a readable ledger with no gap keeps ok:true and drops the streak", async () => {
    const beat = await run({});
    expect(beat).toMatchObject({
      ok: true,
      ledger_read_failures: 0,
      drift: [],
      ledger_gap_streak: {},
    });
  });

  it("a failed read of its own previous state or of the news feed is a failed check, not a skip", async () => {
    const noPrevious = await run({
      previous: async () => {
        throw new Error("db down");
      },
    });
    expect(noPrevious.ok).toBe(false);
    expect(noPrevious.drift).toEqual([{ kind: "check_failed", check: "previous_state" }]);
    expect(eventsFrom(noPrevious).map((f) => [f.rule, f.severity])).toEqual([
      ["gateway.check_failed", "alert"],
    ]);

    const bifrost = mockBifrost([budgeted()]);
    const noRss = (async (input: URL | RequestInfo, init?: RequestInit) =>
      new URL(String(input)).pathname === "/api/rss/settings"
        ? new Response("boom", { status: 500 })
        : bifrost.fetch(input, init)) as typeof fetch;
    const beat = await run({ fetch: noRss });
    expect(beat.ok).toBe(false);
    expect(beat.check_failures).toEqual(["news_feed"]);
  });
});

describe("the Bifrost client never hands out a key value", () => {
  it("strips value from listed keys and refuses odd ids", async () => {
    const bifrost = mockBifrost([mockKey("vk-1")]);
    const admin = createBifrostAdmin(ADMIN, bifrost.fetch);
    const list = await admin.listVirtualKeys();
    expect(JSON.stringify(list)).not.toContain(SECRET_PREFIX);
    expect(list.keys[0]).toMatchObject({ id: "vk-1", isActive: true, tokenMaxLimit: 200_000 });
    expect(list).toMatchObject({ badIds: [], unparsed: 0, complete: true });
    await expect(admin.disableVirtualKey("../config")).rejects.toThrow("bifrost: bad_response");
    expect(bifrost.calls.some((c) => c.path.includes(".."))).toBe(false);
  });

  it("errors say kind and status, never the body", async () => {
    const bifrost = mockBifrost([]);
    bifrost.setAuth(false);
    const error = await createBifrostAdmin(ADMIN, bifrost.fetch)
      .listVirtualKeys()
      .catch((e: unknown) => e);
    expect(String(error)).toBe("BifrostError: bifrost: auth_failed (HTTP 401)");
  });
});

/* -------------------------------------------------------------------------- */
/* the cron route's handler                                                   */
/* -------------------------------------------------------------------------- */

describe("handleGatewayReconcileCron", () => {
  const request = (secret?: string) =>
    new Request("http://localhost/api/cron/gateway-reconcile", {
      method: "POST",
      headers: secret === undefined ? {} : { "X-Cron-Secret": secret },
    });
  const reconcile = vi.fn((): ReconcileDeps => ({
    admin: null,
    loadMandates: async () => [],
    previousDetail: async () => null,
    ledgerSpendSince: async () => 0,
    heartbeat: async () => undefined,
    now: () => NOW,
    log: () => undefined,
  }));

  beforeEach(() => reconcile.mockClear());

  it("401 without or with a wrong secret, and builds nothing", async () => {
    expect(
      (await handleGatewayReconcileCron({ cronSecret: "s3", reconcile }, request())).status,
    ).toBe(401);
    expect(
      (await handleGatewayReconcileCron({ cronSecret: "s3", reconcile }, request("nope"))).status,
    ).toBe(401);
    expect(reconcile).not.toHaveBeenCalled();
  });

  it("500 when CRON_SECRET is not configured", async () => {
    expect(
      (await handleGatewayReconcileCron({ cronSecret: undefined, reconcile }, request("x"))).status,
    ).toBe(500);
  });

  it("200 with the counts for the right secret", async () => {
    const outcome = await handleGatewayReconcileCron(
      { cronSecret: "s3", reconcile },
      request("s3"),
    );
    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ gateway: "not_configured" });
    expect(JSON.stringify(outcome.log)).not.toContain('s3"');
  });
});

/* -------------------------------------------------------------------------- */
/* the ledger puller                                                          */
/* -------------------------------------------------------------------------- */

const row = (overrides: Record<string, unknown> = {}) => ({
  id: "log-1",
  timestamp: "2026-11-12T11:25:36.678314218Z",
  provider: "deepseek",
  model: "deepseek-v4-flash",
  status: "success",
  latency: 1.088703,
  virtual_key_id: "vk-active",
  token_usage: {
    prompt_tokens: 1000,
    prompt_tokens_details: { cached_read_tokens: 200 },
    completion_tokens: 500,
  },
  cost: 0.000452470127,
  content_hidden: true,
  ...overrides,
});

describe("mapLogRow", () => {
  const pick = (raw: unknown) => {
    const bifrost = createBifrostAdmin(ADMIN, (async () =>
      Response.json({ logs: [raw] })) as unknown as typeof fetch);
    return bifrost.listLogs({ start: "a", end: "b", offset: 0, limit: 1 }).then((p) => p.rows[0]!);
  };
  const ctx = { mandateId: M_ACTIVE, meter: "api" as const };

  it("maps a successful call (cached tokens split out, ms latency, ms timestamp)", async () => {
    const mapped = mapLogRow(await pick(row()), ctx, NOW);
    expect(mapped).toEqual({
      record: {
        p_source: "gateway",
        p_meter: "api",
        p_provider: "deepseek",
        p_mandate_id: M_ACTIVE,
        p_model: "deepseek-v4-flash",
        p_input_tokens: 800,
        p_output_tokens: 500,
        p_cached_tokens: 200,
        p_cost_eur: 0.000452470127,
        p_latency_ms: 1,
        p_outcome: "ok",
        p_external_id: "log-1",
        p_occurred_at: "2026-11-12T11:25:36.678Z",
      },
    });
  });

  it("turns a NaN, infinite or negative cost into an error row with €0 (tokens kept), never a cost", async () => {
    for (const bad of [{ cost: "NaN" }, { cost: "Infinity" }, { cost: -1 }]) {
      const mapped = mapLogRow(await pick(row(bad)), ctx, NOW);
      if (!("record" in mapped)) throw new Error("expected a record");
      expect(mapped.record).toMatchObject({
        p_outcome: "error",
        p_cost_eur: 0,
        p_input_tokens: 800,
      });
    }
  });

  it("a NaN token count makes the row an error row with no tokens (a finite cost is still money spent)", async () => {
    const mapped = mapLogRow(await pick(row({ token_usage: { prompt_tokens: "NaN" } })), ctx, NOW);
    if (!("record" in mapped)) throw new Error("expected a record");
    expect(mapped.record).toMatchObject({
      p_outcome: "error",
      p_input_tokens: 0,
      p_output_tokens: 0,
      p_cached_tokens: 0,
    });
    expect(mapped.record.p_cost_eur).toBe(0.000452470127);
  });

  it("puts no € on the subscription meter and no mandate on an unknown key", async () => {
    const sub = mapLogRow(
      await pick(row({ provider: "anthropic", model: "claude-opus-5-5" })),
      { mandateId: M_SUB, meter: "subscription" },
      NOW,
    );
    expect(sub).toMatchObject({
      record: { p_meter: "subscription", p_cost_eur: 0, p_input_tokens: 800 },
    });
    const unknown = mapLogRow(await pick(row()), null, NOW);
    expect(unknown).toMatchObject({ record: { p_mandate_id: null, p_meter: "api" } });
  });

  it("classifies refusals from the error type or Bifrost's wording", async () => {
    expect(
      classifyOutcome(
        await pick(row({ status: "error", error_details: { type: "budget_exceeded" } })),
      ),
    ).toBe("refused_budget");
    expect(
      classifyOutcome(
        await pick(
          row({
            status: "error",
            content_summary: "token limit exceeded (3000/3000, resets every 1m)",
          }),
        ),
      ),
    ).toBe("refused_rate");
    expect(
      classifyOutcome(
        await pick(
          row({
            status: "error",
            content_summary: "Model 'deepseek-v4-pro' is not allowed for virtual key 'm'",
          }),
        ),
      ),
    ).toBe("refused_mandate");
    expect(
      classifyOutcome(await pick(row({ status: "error", content_summary: "upstream 500" }))),
    ).toBe("error");
  });

  it("skips rows record_usage would refuse (older than 34 days, in the future) and cleans odd fields", async () => {
    expect(mapLogRow(await pick(row({ timestamp: "2026-09-01T00:00:00Z" })), ctx, NOW)).toEqual({
      skip: "too_old",
    });
    expect(mapLogRow(await pick(row({ timestamp: "2026-11-12T12:00:00Z" })), ctx, NOW)).toEqual({
      skip: "in_the_future",
    });
    expect(
      mapLogRow(await pick(row({ provider: "Deep Seek!", model: "bad model; drop" })), ctx, NOW),
    ).toMatchObject({ record: { p_provider: "unknown", p_model: null } });
  });
});

/* A fake admin for the puller: logs held in memory, filtered by start_time (inclusive, ns) and
   end_time, ascending by (timestamp, id), paged by offset. Every listLogs call advances `clock` by
   one second, so a tick's time budget is measured in pages. */
function logAdmin(
  source: () => Record<string, unknown>[],
  clock: { t: number },
): BifrostAdmin & { pages: number } {
  const state = { pages: 0 };
  const admin = {
    get pages() {
      return state.pages;
    },
    async listVirtualKeys() {
      return { keys: [], badIds: [], unparsed: 0, complete: true };
    },
    async disableVirtualKey() {},
    async deleteVirtualKey() {},
    async droppedLogs() {
      return 0;
    },
    async newsFeedEnabled() {
      return false;
    },
    async listLogs(q: { start: string; end: string; offset: number; limit: number }) {
      state.pages += 1;
      clock.t += 1000;
      const start = timestampNs(q.start) as bigint;
      const end = timestampNs(q.end) as bigint;
      const rows = source()
        .filter((r) => {
          const ns = timestampNs(r.timestamp as string) as bigint;
          return ns >= start && ns <= end;
        })
        .sort((x, y) => {
          const a = timestampNs(x.timestamp as string) as bigint;
          const b = timestampNs(y.timestamp as string) as bigint;
          return a < b ? -1 : a > b ? 1 : String(x.id).localeCompare(String(y.id));
        })
        .slice(q.offset, q.offset + q.limit)
        .map((r) => pickLogRow(r))
        .filter((r): r is NonNullable<typeof r> => r !== null);
      return { rows, total: null };
    },
  };
  return admin;
}

describe("pullOnce", () => {
  const ctx = (id: string) =>
    id === "vk-active" ? { mandateId: M_ACTIVE, meter: "api" as const } : null;
  function ledgerDeps(
    admin: BifrostAdmin,
    clock: { t: number },
    recordUsage?: LedgerDeps["recordUsage"],
  ) {
    const logs = sink();
    const recorded: UsageRecord[] = [];
    const deps: LedgerDeps = {
      admin,
      keyContext: vi.fn(async (id: string) => ctx(id)),
      recordUsage:
        recordUsage ??
        (async (r) => {
          const duplicate = recorded.some((x) => x.p_external_id === r.p_external_id);
          if (!duplicate) recorded.push(r);
          return { duplicate };
        }),
      now: () => new Date(clock.t),
      log: logs.log,
      budgetMs: 10_000,
      memory: new Map(),
    };
    return { deps, logs, recorded };
  }
  const at = (clock: { t: number }, msAgo: number, extraNs = "") =>
    new Date(clock.t - msAgo).toISOString().replace("Z", `${extraNs}Z`);

  it("records every final row once, passes over a refused row, counts an unknown key, moves the cursor", async () => {
    const clock = { t: NOW.getTime() };
    const rows = [
      row({ id: "a", timestamp: at(clock, 4 * 60_000) }),
      row({ id: "b", timestamp: at(clock, 3 * 60_000), virtual_key_id: "vk-unknown", cost: 0.25 }),
      row({ id: "c", timestamp: at(clock, 2 * 60_000) }),
    ];
    const reject = vi.fn(async (r: UsageRecord) => {
      if (r.p_external_id === "c")
        throw Object.assign(new Error("record_usage: already recorded with different content"), {
          code: "23505",
        });
      return { duplicate: false };
    });
    const { deps, logs } = ledgerDeps(
      logAdmin(() => rows, clock),
      clock,
      reject,
    );
    const result = await pullOnce(deps, {
      cursor: new Date(clock.t - 10 * 60_000).toISOString(),
      gatewayOkAt: null,
      pass: null,
    });
    expect(result).toMatchObject({
      recorded: 1,
      rejected: 1,
      unattributed: 1,
      unattributedEur: 0.25,
      drained: true,
      gateway: "ok",
    });
    expect(result.state.cursor).toBe(new Date(NOW.getTime() - 30_000).toISOString());
    expect(result.state.pass).toBeNull();
    expect(logs.out).toEqual([
      {
        event: "ledger.row_rejected",
        external_id: "c",
        error: expect.stringContaining("record_usage"),
      },
    ]);
  });

  it("a 7-minute stream shown as processing is recorded when it ends; the cursor waits for it", async () => {
    const clock = { t: NOW.getTime() };
    const startedAt = at(clock, 0, "123456");
    let status = "processing";
    const source = () => [
      row({
        id: "long",
        timestamp: startedAt,
        status,
        ...(status === "processing" ? { token_usage: null, cost: null } : {}),
      }),
    ];
    const { deps, recorded } = ledgerDeps(logAdmin(source, clock), clock);
    let state: LedgerState = {
      cursor: new Date(clock.t - 60_000).toISOString(),
      gatewayOkAt: null,
      pass: null,
    };
    const cursors: string[] = [];
    for (let minute = 1; minute <= 7; minute += 1) {
      clock.t = NOW.getTime() + minute * 60_000;
      if (minute === 7) status = "success";
      const result = await pullOnce(deps, state);
      state = result.state;
      cursors.push(state.cursor as string);
      if (minute < 7) {
        expect(result.inFlight).toBe(1);
        expect(Date.parse(state.cursor as string)).toBeLessThanOrEqual(
          Date.parse(startedAt.replace("123456Z", "Z")),
        );
      }
    }
    expect(recorded.map((r) => r.p_external_id)).toEqual(["long"]);
    expect(recorded[0]).toMatchObject({ p_cost_eur: 0.000452470127, p_input_tokens: 800 });
    // never backwards
    for (let i = 1; i < cursors.length; i += 1) {
      expect(Date.parse(cursors[i] as string)).toBeGreaterThanOrEqual(
        Date.parse(cursors[i - 1] as string),
      );
    }
  });

  it("a call whose row is written only when it ends (7 minutes after its start time) is recorded", async () => {
    const clock = { t: NOW.getTime() };
    const startedAt = at(clock, 0);
    let written = false;
    const source = () => (written ? [row({ id: "late", timestamp: startedAt })] : []);
    const { deps, recorded } = ledgerDeps(logAdmin(source, clock), clock);
    let state: LedgerState = {
      cursor: new Date(clock.t).toISOString(),
      gatewayOkAt: null,
      pass: null,
    };
    for (let minute = 1; minute <= 8; minute += 1) {
      clock.t = NOW.getTime() + minute * 60_000;
      if (minute === 7) written = true;
      state = (await pullOnce(deps, state)).state;
    }
    expect(recorded.map((r) => r.p_external_id)).toEqual(["late"]);
  });

  // About a second alone; the default 5 s runs out when the machine is busy.
  it(
    "12,000 rows in 4 minutes drain over several ticks (keyset, no frozen cursor), then later spend is recorded",
    { timeout: 20_000 },
    async () => {
      const clock = { t: NOW.getTime() };
      const base = clock.t - 6 * 60_000;
      const burst = Array.from({ length: 12_000 }, (_, i) =>
        row({
          id: `burst-${String(i).padStart(5, "0")}`,
          timestamp: new Date(base + Math.floor(i / 50) * 1000).toISOString(),
          cost: 0.0001,
        }),
      );
      const later: Record<string, unknown>[] = [];
      const admin = logAdmin(() => [...burst, ...later], clock);
      const { deps, recorded } = ledgerDeps(admin, clock);
      let state: LedgerState = {
        cursor: new Date(base - 60_000).toISOString(),
        gatewayOkAt: null,
        pass: null,
      };
      const cursors: (string | null)[] = [];
      let ticks = 0;
      let drained = false;
      while (!drained && ticks < 10) {
        ticks += 1;
        clock.t += 60_000;
        const result = await pullOnce(deps, state);
        state = result.state;
        drained = result.drained;
        cursors.push(state.cursor);
      }
      expect(ticks).toBeGreaterThan(1); // a 10-page budget (5,000 rows) per tick
      expect(recorded).toHaveLength(12_000);
      expect(new Set(recorded.map((r) => r.p_external_id)).size).toBe(12_000);
      for (let i = 1; i < cursors.length; i += 1) {
        expect(Date.parse(cursors[i] ?? "0")).toBeGreaterThanOrEqual(
          Date.parse(cursors[i - 1] ?? "0"),
        );
      }
      // later spend: recorded within a few ticks (each new pass re-reads the 20-minute overlap, from
      // memory, without a database call per row)
      clock.t += 60_000;
      later.push(
        row({ id: "after-burst", timestamp: new Date(clock.t - 45_000).toISOString(), cost: 0.42 }),
      );
      const callsBefore = recorded.length;
      for (
        let tick = 0;
        tick < 6 && !recorded.some((r) => r.p_external_id === "after-burst");
        tick += 1
      ) {
        clock.t += 60_000;
        const result = await pullOnce(deps, state);
        state = result.state;
        expect(result.recorded).toBeLessThanOrEqual(1);
      }
      expect(recorded.slice(callsBefore).map((r) => r.p_external_id)).toEqual(["after-burst"]);
      expect(recorded.at(-1)).toMatchObject({ p_cost_eur: 0.42 });
    },
  );

  it("a backlog with the cursor more than 10 min behind is lagging (heartbeat ok: false)", async () => {
    const clock = { t: NOW.getTime() };
    const old = clock.t - 15 * 60_000;
    const rows = Array.from({ length: 6_000 }, (_, i) =>
      row({ id: `r${i}`, timestamp: new Date(old + i).toISOString() }),
    );
    const { deps } = ledgerDeps(
      logAdmin(() => rows, clock),
      clock,
    );
    const result = await pullOnce(deps, {
      cursor: new Date(old - 1000).toISOString(),
      gatewayOkAt: null,
      pass: null,
    });
    expect(result).toMatchObject({ drained: false, lagging: true });
    expect(ledgerHeartbeatDetail(result)).toMatchObject({ ok: false, lagging: true });
    // through the store's redaction, as the heartbeat really travels (a key named "pass" was lost)
    const stored = boundedDetail(ledgerHeartbeatDetail(result));
    expect(ledgerStateFrom(stored).pass).toEqual(result.state.pass);
    expect(result.state.pass?.afterTs).toBeTruthy();
  });

  it("a row older than the keyset position in a page is processed and counted, never dropped", async () => {
    const clock = { t: NOW.getTime() };
    const rows = [
      row({ id: "new", timestamp: at(clock, 60_000) }),
      row({ id: "old", timestamp: at(clock, 7 * 60_000) }),
    ];
    // an admin that returns the rows in the order given (not sorted)
    const unsorted: BifrostAdmin = {
      ...logAdmin(() => [], clock),
      async listLogs() {
        return {
          rows: rows
            .map((r) => pickLogRow(r))
            .filter((r): r is NonNullable<typeof r> => r !== null),
          total: null,
        };
      },
    };
    const { deps, recorded } = ledgerDeps(unsorted, clock);
    const result = await pullOnce(deps, {
      cursor: new Date(clock.t - 10 * 60_000).toISOString(),
      gatewayOkAt: null,
      pass: null,
    });
    expect(recorded.map((r) => r.p_external_id).sort()).toEqual(["new", "old"]);
    expect(result.outOfOrder).toBe(1);
  });

  it("a failed dropped-rows read fails the heartbeat and becomes an alert, not a silent skip", async () => {
    const clock = { t: NOW.getTime() };
    const admin = logAdmin(() => [], clock);
    const broken: BifrostAdmin = {
      ...admin,
      listLogs: admin.listLogs,
      async droppedLogs() {
        throw new Error("bifrost: http_error (HTTP 500)");
      },
    };
    const { deps } = ledgerDeps(broken, clock);
    const result = await pullOnce(deps, {
      cursor: new Date(clock.t - 60_000).toISOString(),
      gatewayOkAt: null,
      pass: null,
    });
    expect(result.checkFailures).toEqual(["logs_dropped"]);
    const detail = ledgerHeartbeatDetail(result);
    expect(detail).toMatchObject({ ok: false, check_failures: ["logs_dropped"] });
    const findings = evaluate(
      snapshot({
        heartbeats: [
          { service: "ledger_puller", beatAt: NOW.toISOString(), detail },
          {
            service: "reconciler",
            beatAt: NOW.toISOString(),
            detail: { gateway: "not_configured" },
          },
        ],
      }),
      DEFAULT_SENTINEL_CONFIG,
    ).findings;
    expect(findings.map((f) => [f.rule, f.severity, f.dedupe])).toEqual([
      ["gateway.check_failed", "alert", "gateway.check_failed:puller:logs_dropped:2026-11-12T11"],
    ]);
  });

  it("keeps the cursor and the last good gateway time when the gateway is down", async () => {
    const bifrost = mockBifrost([], [row()]);
    bifrost.setDown(true);
    const clock = { t: NOW.getTime() };
    const { deps } = ledgerDeps(
      createBifrostAdmin({ baseUrl: "http://torrelume-llm-ledger-proxy:8081" }, bifrost.fetch),
      clock,
    );
    const state: LedgerState = {
      cursor: "2026-11-12T11:20:00.000Z",
      gatewayOkAt: "2026-11-12T11:20:00.000Z",
      pass: null,
    };
    const result = await pullOnce(deps, state);
    expect(result.gateway).toBe("unreachable");
    expect(result.state).toEqual(state);
    expect(ledgerHeartbeatDetail(result)).toMatchObject({
      ok: false,
      gateway: "unreachable",
      gateway_ok_at: state.gatewayOkAt,
    });
  });

  it("the puller's client sends no credential (the ledger proxy injects it)", async () => {
    const bifrost = mockBifrost([], [row()]);
    const admin = createBifrostAdmin(
      { baseUrl: "http://torrelume-llm-ledger-proxy:8081" },
      bifrost.fetch,
    );
    await admin.listLogs({
      start: "2026-11-12T11:00:00Z",
      end: "2026-11-12T11:30:00Z",
      offset: 0,
      limit: 10,
    });
    expect(bifrost.calls[0]?.auth).toBeNull();
  });

  it("starts 7 days back on a first run, 20 min behind the cursor otherwise, never further than 34 days", () => {
    expect(passStart({ cursor: null, gatewayOkAt: null, pass: null }, NOW).toISOString()).toBe(
      "2026-11-05T11:30:00.000Z",
    );
    expect(
      passStart(
        { cursor: "2026-11-12T11:20:00.000Z", gatewayOkAt: null, pass: null },
        NOW,
      ).toISOString(),
    ).toBe("2026-11-12T11:00:00.000Z");
    expect(
      passStart(
        { cursor: "2026-01-01T00:00:00.000Z", gatewayOkAt: null, pass: null },
        NOW,
      ).toISOString(),
    ).toBe("2026-10-09T11:30:00.000Z");
    expect(ledgerStateFrom({ cursor: "2026-11-12T11:00:00Z", gateway_ok_at: 5 })).toEqual({
      cursor: "2026-11-12T11:00:00.000Z",
      gatewayOkAt: null,
      pass: null,
    });
  });
});
