/**
 * @vitest-environment node
 *
 * The route wrapper: real handler and reconciler, a Bifrost admin API faked at the fetch
 * level (its responses carry key plaintext, like the real one), mocked dependency factory. Checks
 * the auth cases and that nothing from a Bifrost response reaches the log line or the body.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createBifrostAdmin } from "@/lib/sentinel/bifrost";
import type { ReconcileDeps } from "@/lib/sentinel/reconcile";

const SECRET = "cron-secret-value";
const LEAK = "sk-bf-PLAINTEXT-must-not-leak";

const state = vi.hoisted(() => ({
  heartbeats: [] as Record<string, unknown>[],
  calls: [] as string[],
}));

function fakeBifrost(): typeof fetch {
  return (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    state.calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
    const key = {
      id: "vk-1",
      name: "m-orphan",
      value: LEAK,
      is_active: true,
      expires_at: "2026-12-01T00:00:00Z",
      provider_configs: [
        { provider: "deepseek", allowed_models: ["deepseek-v4-flash"], key_ids: ["*"] },
      ],
    };
    if (url.pathname === "/api/governance/virtual-keys")
      return Response.json({ virtual_keys: [key], count: 1 });
    if (url.pathname === "/api/governance/virtual-keys/vk-1")
      return Response.json({ virtual_key: { ...key, is_active: false } });
    if (url.pathname === "/api/rss/settings") return Response.json({ enabled: false });
    return new Response(`{"error":"${LEAK}"}`, { status: 500 });
  }) as typeof fetch;
}

vi.mock("@/lib/sentinel/deps", () => ({
  createReconcileDeps: (): ReconcileDeps => ({
    admin: createBifrostAdmin(
      { baseUrl: "http://torrelume-llm:8080", user: "torrelume-admin", password: "pw" },
      fakeBifrost(),
    ),
    loadMandates: async () => [],
    previousDetail: async () => null,
    ledgerSpendSince: async () => 0,
    heartbeat: async (detail) => void state.heartbeats.push(detail),
    now: () => new Date("2026-11-12T11:30:00.000Z"),
    log: (event, fields) => console.info(JSON.stringify({ event, ...fields })),
  }),
}));

const { POST } = await import("./route");

let lines: string[];

beforeEach(() => {
  lines = [];
  state.heartbeats = [];
  state.calls = [];
  process.env.CRON_SECRET = SECRET;
  vi.spyOn(console, "info").mockImplementation((line: unknown) => void lines.push(String(line)));
  vi.spyOn(console, "error").mockImplementation((line: unknown) => void lines.push(String(line)));
  vi.spyOn(console, "warn").mockImplementation((line: unknown) => void lines.push(String(line)));
});

afterEach(() => {
  delete process.env.CRON_SECRET;
  vi.restoreAllMocks();
});

const request = (secret: string | null) =>
  new Request("http://localhost/api/cron/gateway-reconcile", {
    method: "POST",
    headers: secret === null ? {} : { "X-Cron-Secret": secret },
  });

describe("POST /api/cron/gateway-reconcile", () => {
  it("401 without the secret, and the gateway is not touched", async () => {
    const response = await POST(request(null));
    expect(response.status).toBe(401);
    expect(state.calls).toEqual([]);
  });

  it("401 with a wrong secret", async () => {
    expect((await POST(request("wrong"))).status).toBe(401);
    expect(state.calls).toEqual([]);
  });

  it("500 when CRON_SECRET is not configured", async () => {
    delete process.env.CRON_SECRET;
    expect((await POST(request(SECRET))).status).toBe(500);
  });

  it("200: disables the orphan key and answers counts, with no key value anywhere", async () => {
    const response = await POST(request(SECRET));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({ gateway: "ok", keys: 1, disabled: 1, deleted: 0, failed: 0, drift: 1 });
    expect(state.calls).toContain("PUT /api/governance/virtual-keys/vk-1");
    const everything = JSON.stringify({ body, lines, heartbeats: state.heartbeats });
    expect(everything).not.toContain(LEAK);
    expect(everything).not.toContain(SECRET);
    expect(lines.some((line) => line.includes("cron.gateway-reconcile"))).toBe(true);
  });
});
