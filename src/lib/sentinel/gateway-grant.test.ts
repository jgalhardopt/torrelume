/**
 * The only Bifrost calls that give access (a mandate's virtual key on
 * create, the owner's resume / extend / budget edit): the right request, the admin credential only in the header, the
 * one body read cut down to {id, value}, errors without bodies, and a step that never throws. The
 * mock answers with the shapes recorded from Bifrost v2.4.
 */
import { describe, expect, it, vi } from "vitest";

import { BifrostError } from "./bifrost";
import {
  createGatewayGrant,
  gatewayGrantFromEnv,
  runGatewayStep,
  virtualKeyLimits,
  virtualKeyName,
  virtualKeySpec,
  VirtualKeySpecError,
  type VirtualKeyMandate,
} from "./gateway-grant";

const CONFIG = { baseUrl: "http://torrelume-llm:8080", user: "admin", password: "test-password" };

function fakeFetch(status = 200, body = '{"virtual_key":{"value":"sk-bf-secret"}}') {
  return vi.fn(
    async (_url: URL | RequestInfo, _init?: RequestInit) => new Response(body, { status }),
  );
}

describe("createGatewayGrant", () => {
  it("enables a key with PUT is_active:true on the key's path, Basic auth, no redirects", async () => {
    const doFetch = fakeFetch();
    await createGatewayGrant(CONFIG, doFetch as unknown as typeof fetch).enableVirtualKey("vk_1-a");
    const [url, init] = doFetch.mock.calls[0] ?? [];
    expect(String(url)).toBe("http://torrelume-llm:8080/api/governance/virtual-keys/vk_1-a");
    expect(init?.method).toBe("PUT");
    expect(init?.body).toBe('{"is_active":true}');
    expect(init?.redirect).toBe("error");
    expect((init?.headers as Record<string, string>).authorization).toBe(
      `Basic ${Buffer.from("admin:test-password").toString("base64")}`,
    );
  });

  it("re-dates a key with an ISO expiry", async () => {
    const doFetch = fakeFetch();
    await createGatewayGrant(CONFIG, doFetch as unknown as typeof fetch).setVirtualKeyExpiry(
      "vk1",
      "2026-12-10T19:30:00+00:00",
    );
    expect(doFetch.mock.calls[0]?.[1]?.body).toBe('{"expires_at":"2026-12-10T19:30:00.000Z"}');
  });

  it("refuses a key id it would not put in a URL, before any request", async () => {
    const doFetch = fakeFetch();
    const grant = createGatewayGrant(CONFIG, doFetch as unknown as typeof fetch);
    await expect(grant.enableVirtualKey("../api/config")).rejects.toBeInstanceOf(BifrostError);
    expect(doFetch).not.toHaveBeenCalled();
  });

  it("an auth or HTTP failure is a kind and a status, never the body", async () => {
    const grant = createGatewayGrant(CONFIG, fakeFetch(401) as unknown as typeof fetch);
    const error = await grant.enableVirtualKey("vk1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BifrostError);
    expect((error as BifrostError).kind).toBe("auth_failed");
    expect(String(error)).not.toContain("sk-bf-secret");
    const http = await createGatewayGrant(CONFIG, fakeFetch(500) as unknown as typeof fetch)
      .enableVirtualKey("vk1")
      .catch((e: unknown) => e);
    expect((http as BifrostError).kind).toBe("http_error");
  });

  it("a network failure is unreachable", async () => {
    const doFetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const error = await createGatewayGrant(CONFIG, doFetch as unknown as typeof fetch)
      .enableVirtualKey("vk1")
      .catch((e: unknown) => e);
    expect((error as BifrostError).kind).toBe("unreachable");
  });
});

describe("gatewayGrantFromEnv / runGatewayStep", () => {
  it("is null until the gateway is installed", () => {
    expect(gatewayGrantFromEnv({})).toBeNull();
    expect(gatewayGrantFromEnv({ LLM_ADMIN_URL: "http://x", LLM_ADMIN_USER: "a" })).toBeNull();
    expect(
      gatewayGrantFromEnv({
        LLM_ADMIN_URL: "http://x",
        LLM_ADMIN_USER: "a",
        LLM_ADMIN_PASSWORD: "p",
      }),
    ).not.toBeNull();
  });

  it("reports the step without ever throwing", async () => {
    const ok = {
      createVirtualKey: vi.fn(),
      deleteVirtualKey: vi.fn(),
      enableVirtualKey: vi.fn(async () => {}),
      setVirtualKeyExpiry: vi.fn(async () => {}),
      setVirtualKeyLimits: vi.fn(async () => {}),
    };
    expect(await runGatewayStep(null, (g, id) => g.enableVirtualKey(id), ok)).toBe("not_needed");
    expect(await runGatewayStep("vk1", (g, id) => g.enableVirtualKey(id), null)).toBe(
      "not_configured",
    );
    expect(await runGatewayStep("vk1", (g, id) => g.enableVirtualKey(id), ok)).toBe("done");
    expect(ok.enableVirtualKey).toHaveBeenCalledWith("vk1");
    const broken = {
      createVirtualKey: vi.fn(),
      deleteVirtualKey: vi.fn(),
      enableVirtualKey: vi.fn(async () => {
        throw new BifrostError("timeout");
      }),
      setVirtualKeyExpiry: vi.fn(),
      setVirtualKeyLimits: vi.fn(),
    };
    expect(await runGatewayStep("vk1", (g, id) => g.enableVirtualKey(id), broken)).toBe("failed");
  });
});

/* -------------------------------------------------------------------------- */
/* The mandate's virtual key                                                  */
/* -------------------------------------------------------------------------- */

const MANDATE_ID = "bbbbbbbb-0000-4000-8000-0000000000d1";
// Bifrost's value is "sk-bf-" + a UUID (plugins/governance GenerateVirtualKey); a placeholder here.
const VALUE = "sk-bf-00000000-0000-4000-8000-00000000c0de";
const VK_ID = "aa5e3b67-0000-4000-8000-000000000001";

const MANDATE: VirtualKeyMandate = {
  id: MANDATE_ID,
  allowed_models: [
    "deepseek/deepseek-v4-flash",
    "openrouter/deepseek/deepseek-v4.1-flash",
    "claude-haiku-5-5",
    "gemini/gemini-3.5-flash",
  ],
  eur_per_day: 5,
  eur_per_month: 50,
  tokens_per_minute: 200_000,
  expires_at: "2026-12-10T19:30:00.123456+00:00",
};
const PRICED = [
  { model: "deepseek/deepseek-v4-flash", provider: "deepseek" },
  { model: "openrouter/deepseek/deepseek-v4.1-flash", provider: "openrouter" },
  { model: "claude-haiku-5-5", provider: "anthropic" },
  { model: "gemini/gemini-3.5-flash", provider: "gemini" },
  { model: "deepseek/deepseek-v4-pro", provider: "deepseek" },
];

/** Bifrost's create answer: the key with its plaintext value and everything else. */
function created(id = VK_ID, value = VALUE) {
  return JSON.stringify({
    message: "Virtual key created successfully",
    virtual_key: {
      id,
      name: `m-${MANDATE_ID}`,
      value,
      is_active: true,
      metadata: { mandate_id: MANDATE_ID },
      provider_configs: [
        { provider: "deepseek", allowed_models: ["deepseek-v4-flash"], key_ids: ["*"] },
      ],
      budgets: [{ max_limit: 5, reset_duration: "1d", current_usage: 0 }],
      rate_limit: { token_max_limit: 200000, token_reset_duration: "1m" },
      calendar_aligned: true,
      expires_at: "2026-12-10T19:30:00.123Z",
      created_at: "2026-11-10T19:30:00Z",
    },
  });
}

describe("virtualKeySpec", () => {
  it("lists the mandate's models per provider, prefix stripped, with its budgets, tokens/min and expiry", () => {
    expect(virtualKeySpec(MANDATE, PRICED)).toEqual({
      name: `m-${MANDATE_ID}`,
      metadata: { mandate_id: MANDATE_ID },
      provider_configs: [
        { provider: "anthropic", allowed_models: ["claude-haiku-5-5"], key_ids: ["*"] },
        { provider: "deepseek", allowed_models: ["deepseek-v4-flash"], key_ids: ["*"] },
        { provider: "gemini", allowed_models: ["gemini-3.5-flash"], key_ids: ["*"] },
        {
          provider: "openrouter",
          allowed_models: ["deepseek/deepseek-v4.1-flash"],
          key_ids: ["*"],
        },
      ],
      budgets: [
        { max_limit: 5, reset_duration: "1d" },
        { max_limit: 50, reset_duration: "1M" },
      ],
      rate_limit: { token_max_limit: 200_000, token_reset_duration: "1m" },
      calendar_aligned: true,
      // Never after the mandate: Postgres's microseconds are dropped, not rounded up.
      expires_at: "2026-12-10T19:30:00.123Z",
    });
  });

  it("groups two models of one provider, and never sends a wildcard model or empty key_ids", () => {
    const spec = virtualKeySpec(
      { ...MANDATE, allowed_models: ["deepseek/deepseek-v4-pro", "deepseek/deepseek-v4-flash"] },
      PRICED,
    );
    expect(spec.provider_configs).toEqual([
      {
        provider: "deepseek",
        allowed_models: ["deepseek-v4-flash", "deepseek-v4-pro"],
        key_ids: ["*"],
      },
    ]);
    expect(JSON.stringify(spec)).not.toContain('"allowed_models":["*"]');
  });

  it("sends only the limits the mandate sets", () => {
    const monthOnly = virtualKeySpec(
      { ...MANDATE, eur_per_day: null, tokens_per_minute: null },
      PRICED,
    );
    expect(monthOnly.budgets).toEqual([{ max_limit: 50, reset_duration: "1M" }]);
    expect(monthOnly).not.toHaveProperty("rate_limit");
    const none = virtualKeySpec({ ...MANDATE, eur_per_day: null, eur_per_month: null }, PRICED);
    expect(none).not.toHaveProperty("budgets");
    expect(virtualKeySpec({ ...MANDATE, eur_per_day: 0 }, PRICED).budgets?.[0]).toEqual({
      max_limit: 0,
      reset_duration: "1d",
    });
  });

  it("refuses a model the gateway does not price, naming it", () => {
    const error = (() => {
      try {
        virtualKeySpec(
          { ...MANDATE, allowed_models: ["deepseek-flash", "claude-haiku-5-5"] },
          PRICED,
        );
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(VirtualKeySpecError);
    expect((error as VirtualKeySpecError).reason).toBe("unpriced_model");
    expect((error as VirtualKeySpecError).models).toEqual(["deepseek-flash"]);
  });

  it("refuses a broken mandate (id, expiry, no model, a bad budget)", () => {
    for (const bad of [
      { ...MANDATE, id: "not-a-uuid" },
      { ...MANDATE, expires_at: "soon" },
      { ...MANDATE, allowed_models: [] },
      { ...MANDATE, eur_per_day: Number.NaN },
      { ...MANDATE, eur_per_month: -1 },
      { ...MANDATE, tokens_per_minute: 1.5 },
    ]) {
      expect(() => virtualKeySpec(bad, PRICED)).toThrow(VirtualKeySpecError);
    }
    expect(() =>
      virtualKeySpec(MANDATE, [...PRICED.slice(1), { model: PRICED[0]!.model, provider: "Bad P" }]),
    ).toThrow(VirtualKeySpecError);
  });

  it("names the key m-<mandate uuid>, with a suffix only when asked", () => {
    expect(virtualKeyName(MANDATE_ID.toUpperCase())).toBe(`m-${MANDATE_ID}`);
    expect(virtualKeySpec(MANDATE, PRICED, { nameSuffix: "mh9x2k" }).name).toBe(
      `m-${MANDATE_ID}-mh9x2k`,
    );
    expect(() => virtualKeyName(MANDATE_ID, "../x")).toThrow(VirtualKeySpecError);
  });
});

describe("createVirtualKey / deleteVirtualKey", () => {
  it("POSTs the spec exactly to /api/governance/virtual-keys and returns only {id, value}", async () => {
    const doFetch = fakeFetch(200, created());
    const spec = virtualKeySpec(MANDATE, PRICED);
    const key = await createGatewayGrant(
      CONFIG,
      doFetch as unknown as typeof fetch,
    ).createVirtualKey(spec);
    expect(key).toEqual({ id: VK_ID, value: VALUE });
    const [url, init] = doFetch.mock.calls[0] ?? [];
    expect(String(url)).toBe("http://torrelume-llm:8080/api/governance/virtual-keys");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      name: `m-${MANDATE_ID}`,
      metadata: { mandate_id: MANDATE_ID },
      provider_configs: [
        { provider: "anthropic", allowed_models: ["claude-haiku-5-5"], key_ids: ["*"] },
        { provider: "deepseek", allowed_models: ["deepseek-v4-flash"], key_ids: ["*"] },
        { provider: "gemini", allowed_models: ["gemini-3.5-flash"], key_ids: ["*"] },
        {
          provider: "openrouter",
          allowed_models: ["deepseek/deepseek-v4.1-flash"],
          key_ids: ["*"],
        },
      ],
      budgets: [
        { max_limit: 5, reset_duration: "1d" },
        { max_limit: 50, reset_duration: "1M" },
      ],
      rate_limit: { token_max_limit: 200000, token_reset_duration: "1m" },
      calendar_aligned: true,
      expires_at: "2026-12-10T19:30:00.123Z",
    });
    expect(init?.redirect).toBe("error");
    const headers = init?.headers as Record<string, string>;
    expect(headers.authorization).toBe(
      `Basic ${Buffer.from("admin:test-password").toString("base64")}`,
    );
    expect(headers["content-type"]).toBe("application/json");
    expect(JSON.stringify(init?.body)).not.toContain("test-password");
  });

  it("a refusal (409 name taken, 400, 401, 500) is a kind and a status, never the body", async () => {
    const spec = virtualKeySpec(MANDATE, PRICED);
    for (const [status, kind] of [
      [409, "http_error"],
      [400, "http_error"],
      [401, "auth_failed"],
      [500, "http_error"],
    ] as const) {
      // A body that even carries a value: it must never surface.
      const error = await createGatewayGrant(
        CONFIG,
        fakeFetch(status, created()) as unknown as typeof fetch,
      )
        .createVirtualKey(spec)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BifrostError);
      expect((error as BifrostError).kind).toBe(kind);
      expect((error as BifrostError).status).toBe(status);
      expect(JSON.stringify(error) + String(error)).not.toContain(VALUE);
    }
  });

  it("a 2xx that is not a created key is bad_response, without its body", async () => {
    const spec = virtualKeySpec(MANDATE, PRICED);
    for (const body of [
      "not json",
      JSON.stringify({ message: "ok" }),
      created("../api/config"),
      created(VK_ID, "not-a-bifrost-value"),
      created(VK_ID, `${VALUE} `),
      JSON.stringify({ virtual_key: { id: VK_ID, value: VALUE, pad: "x".repeat(300_000) } }),
    ]) {
      const error = await createGatewayGrant(
        CONFIG,
        fakeFetch(200, body) as unknown as typeof fetch,
      )
        .createVirtualKey(spec)
        .catch((e: unknown) => e);
      expect((error as BifrostError).kind).toBe("bad_response");
      expect(String(error)).not.toContain(VALUE);
      expect(String(error)).not.toContain("not-a-bifrost-value");
    }
  });

  it("a hung gateway is a timeout, an unreachable one is unreachable", async () => {
    const hang = vi.fn(
      (_url: URL | RequestInfo, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        }),
    );
    const spec = virtualKeySpec(MANDATE, PRICED);
    const timeout = await createGatewayGrant(
      { ...CONFIG, timeoutMs: 20 },
      hang as unknown as typeof fetch,
    )
      .createVirtualKey(spec)
      .catch((e: unknown) => e);
    expect((timeout as BifrostError).kind).toBe("timeout");
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const unreachable = await createGatewayGrant(CONFIG, down as unknown as typeof fetch)
      .createVirtualKey(spec)
      .catch((e: unknown) => e);
    expect((unreachable as BifrostError).kind).toBe("unreachable");
  });

  it("a body that stalls after the headers is a timeout too", async () => {
    const stall = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      const body = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener("abort", () =>
            controller.error(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        },
      });
      return new Response(body, { status: 200 });
    });
    const error = await createGatewayGrant(
      { ...CONFIG, timeoutMs: 20 },
      stall as unknown as typeof fetch,
    )
      .createVirtualKey(virtualKeySpec(MANDATE, PRICED))
      .catch((e: unknown) => e);
    expect((error as BifrostError).kind).toBe("timeout");
  });

  it("deletes by id (rollback); already gone (404) is fine; other failures are not", async () => {
    const doFetch = fakeFetch(200, '{"message":"Virtual key deleted successfully"}');
    await createGatewayGrant(CONFIG, doFetch as unknown as typeof fetch).deleteVirtualKey(VK_ID);
    const [url, init] = doFetch.mock.calls[0] ?? [];
    expect(String(url)).toBe(`http://torrelume-llm:8080/api/governance/virtual-keys/${VK_ID}`);
    expect(init?.method).toBe("DELETE");
    expect(init?.body).toBeUndefined();
    await expect(
      createGatewayGrant(
        CONFIG,
        fakeFetch(404, '{"error":"Virtual key not found"}') as unknown as typeof fetch,
      ).deleteVirtualKey(VK_ID),
    ).resolves.toBeUndefined();
    const failed = await createGatewayGrant(CONFIG, fakeFetch(500) as unknown as typeof fetch)
      .deleteVirtualKey(VK_ID)
      .catch((e: unknown) => e);
    expect((failed as BifrostError).kind).toBe("http_error");
    const none = fakeFetch();
    await expect(
      createGatewayGrant(CONFIG, none as unknown as typeof fetch).deleteVirtualKey("a/../b"),
    ).rejects.toBeInstanceOf(BifrostError);
    expect(none).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/* "Editar orçamento"                                                         */
/* -------------------------------------------------------------------------- */

describe("virtualKeyLimits / setVirtualKeyLimits", () => {
  const LIMITS = { eur_per_day: 2.5, eur_per_month: 60, tokens_per_minute: 150_000 };

  it("builds the full budgets list and the rate limit the same way the create body does", () => {
    expect(virtualKeyLimits(LIMITS)).toEqual({
      budgets: [
        { max_limit: 2.5, reset_duration: "1d" },
        { max_limit: 60, reset_duration: "1M" },
      ],
      rate_limit: { token_max_limit: 150_000, token_reset_duration: "1m" },
    });
    const spec = virtualKeySpec({ ...MANDATE, ...LIMITS }, PRICED);
    expect(virtualKeyLimits(LIMITS)).toEqual({
      budgets: spec.budgets,
      rate_limit: spec.rate_limit,
    });
    // A cap that is not set is left out of the list, which Bifrost replaces as a whole.
    expect(virtualKeyLimits({ ...LIMITS, eur_per_day: null }).budgets).toEqual([
      { max_limit: 60, reset_duration: "1M" },
    ]);
    expect(
      virtualKeyLimits({ ...LIMITS, eur_per_month: null, eur_per_day: 0.0025 }).budgets,
    ).toEqual([{ max_limit: 0.0025, reset_duration: "1d" }]);
  });

  it("never builds a body that would uncap the key or drop its rate limit", () => {
    for (const bad of [
      { ...LIMITS, eur_per_day: null, eur_per_month: null },
      { ...LIMITS, tokens_per_minute: null },
      { ...LIMITS, tokens_per_minute: 0 },
      { ...LIMITS, eur_per_day: Number.NaN },
      { ...LIMITS, eur_per_month: Number.POSITIVE_INFINITY },
      { ...LIMITS, eur_per_day: -1 },
    ]) {
      expect(() => virtualKeyLimits(bad)).toThrow(VirtualKeySpecError);
    }
  });

  it("PUTs exactly {budgets, rate_limit} on the key's path: no is_active, no expiry, no reset", async () => {
    const doFetch = fakeFetch(200, created());
    await createGatewayGrant(CONFIG, doFetch as unknown as typeof fetch).setVirtualKeyLimits(
      VK_ID,
      LIMITS,
    );
    expect(doFetch).toHaveBeenCalledTimes(1);
    const [url, init] = doFetch.mock.calls[0] ?? [];
    expect(String(url)).toBe(`http://torrelume-llm:8080/api/governance/virtual-keys/${VK_ID}`);
    expect(init?.method).toBe("PUT");
    expect(init?.body).toBe(
      '{"budgets":[{"max_limit":2.5,"reset_duration":"1d"},{"max_limit":60,"reset_duration":"1M"}],' +
        '"rate_limit":{"token_max_limit":150000,"token_reset_duration":"1m"}}',
    );
    expect(init?.redirect).toBe("error");
    expect((init?.headers as Record<string, string>).authorization).toBe(
      `Basic ${Buffer.from("admin:test-password").toString("base64")}`,
    );
  });

  it("refuses a bad body or key id before any request; a failure is a kind, never the body", async () => {
    const none = fakeFetch();
    const grant = createGatewayGrant(CONFIG, none as unknown as typeof fetch);
    await expect(
      grant.setVirtualKeyLimits(VK_ID, { ...LIMITS, eur_per_day: null, eur_per_month: null }),
    ).rejects.toBeInstanceOf(VirtualKeySpecError);
    await expect(grant.setVirtualKeyLimits("../api/config", LIMITS)).rejects.toBeInstanceOf(
      BifrostError,
    );
    expect(none).not.toHaveBeenCalled();
    const error = await createGatewayGrant(
      CONFIG,
      fakeFetch(500, created()) as unknown as typeof fetch,
    )
      .setVirtualKeyLimits(VK_ID, LIMITS)
      .catch((e: unknown) => e);
    expect((error as BifrostError).kind).toBe("http_error");
    expect(String(error)).not.toContain(VALUE);
  });
});
