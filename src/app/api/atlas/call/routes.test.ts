// @vitest-environment node
/**
 * Every `/api/atlas/call/*` route through its route file (docs/02 §11): the gate
 * (unauthenticated, not admin, stale OTP, cross-site), the envelope (422, 413, 404, no-store) and
 * the main path, over the in-memory store and fake Google / Hermes / Telegram.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetRateLimit } from "@/lib/ratelimit";
import { resetHandoffRegistry } from "@/lib/voice/handoffs";
import { ADMIN, callRequest, flush, makeDeps, type TestDeps } from "@/test/voice";

const getAdminUser = vi.fn();
const getSessionUser = vi.fn();
vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getSessionUser }));
vi.mock("@/lib/log", async (original) => ({
  ...(await original<typeof import("@/lib/log")>()),
  log: vi.fn(),
}));
let deps: TestDeps;
vi.mock("@/lib/voice/deps", () => ({ createCallDeps: () => deps }));

const token = await import("./token/route");
const tool = await import("./tool/route");
const handoff = await import("./handoff/[id]/route");
const transcript = await import("./transcript/route");
const end = await import("./end/route");
const cron = await import("../../cron/atlas-calls/route");

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  resetRateLimit();
  resetHandoffRegistry();
  deps = makeDeps();
  getAdminUser.mockResolvedValue(ADMIN);
  getSessionUser.mockResolvedValue(ADMIN);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

async function newCall(): Promise<string> {
  const r = await token.POST(callRequest("/api/atlas/call/token", { body: {} }));
  expect(r.status).toBe(200);
  return (await r.json()).call_id;
}

type Route = { name: string; call: (init: Parameters<typeof callRequest>[1]) => Promise<Response> };
const ROUTES: Route[] = [
  {
    name: "token",
    call: (i) => token.POST(callRequest("/api/atlas/call/token", { body: {}, ...i })),
  },
  {
    name: "tool",
    call: (i) =>
      tool.POST(
        callRequest("/api/atlas/call/tool", {
          body: { call_id: "00000000-0000-4000-8000-0000000000c1", tool: "agenda", args: {} },
          ...i,
        }),
      ),
  },
  {
    name: "handoff",
    call: (i) =>
      handoff.GET(
        callRequest("/api/atlas/call/handoff/x", i),
        ctx("00000000-0000-4000-8000-0000000000d1"),
      ),
  },
  {
    name: "transcript",
    call: (i) =>
      transcript.POST(
        callRequest("/api/atlas/call/transcript", {
          body: {
            call_id: "00000000-0000-4000-8000-0000000000c1",
            client_now: new Date().toISOString(),
            turns: [{ seq: 1, role: "user", text: "olá", at: new Date().toISOString() }],
          },
          ...i,
        }),
      ),
  },
  {
    name: "end",
    call: (i) =>
      end.POST(
        callRequest("/api/atlas/call/end", {
          body: {
            call_id: "00000000-0000-4000-8000-0000000000c1",
            client_now: new Date().toISOString(),
            end_reason: "hangup",
          },
          ...i,
        }),
      ),
  },
];

describe("the gate, on every call route (docs/02 §10/§11)", () => {
  for (const route of ROUTES) {
    it(`${route.name}: 401 unauthenticated without a session`, async () => {
      getAdminUser.mockResolvedValue(null);
      getSessionUser.mockResolvedValue(null);
      const r = await route.call({});
      expect(r.status).toBe(401);
      expect((await r.json()).error.code).toBe("unauthenticated");
      expect(deps.mints).toHaveLength(0);
    });
    it(`${route.name}: 403 for a signed-in non-admin`, async () => {
      getAdminUser.mockResolvedValue(null);
      getSessionUser.mockResolvedValue({ id: "u2", email: "guest@x.test" });
      const r = await route.call({});
      expect(r.status).toBe(403);
      expect((await r.json()).error.code).toBe("forbidden");
    });
    it(`${route.name}: 401 otp_required with a stale or missing OTP mark`, async () => {
      for (const otpAt of [null, Date.now() - 8 * 24 * 60 * 60 * 1000]) {
        const r = await route.call({ otpAt });
        expect(r.status).toBe(401);
        expect((await r.json()).error.code).toBe("otp_required");
      }
      expect(deps.store.calls.size).toBe(0);
    });
    it(`${route.name}: no-store on the answer`, async () => {
      const r = await route.call({});
      expect(r.headers.get("cache-control")).toBe("no-store");
    });
  }
  for (const route of ROUTES.filter((r) => r.name !== "handoff")) {
    it(`${route.name}: 403 on a cross-site write`, async () => {
      const r = await route.call({ headers: { "sec-fetch-site": "cross-site" } });
      expect(r.status).toBe(403);
    });
  }
});

describe("envelope", () => {
  it("422 for a body that is not JSON, bad JSON, or fails the schema", async () => {
    const notJson = await token.POST(
      callRequest("/api/atlas/call/token", {
        body: "{}",
        headers: { "content-type": "text/plain" },
      }),
    );
    expect(notJson.status).toBe(422);
    const bad = await token.POST(callRequest("/api/atlas/call/token", { body: "{" }));
    expect(bad.status).toBe(422);
    const extra = await token.POST(
      callRequest("/api/atlas/call/token", { body: { voice: "Zephyr" } }),
    );
    expect(extra.status).toBe(422);
    expect((await extra.json()).error.message).toBe("Pedido inválido.");
    const toolBad = await tool.POST(
      callRequest("/api/atlas/call/tool", { body: { call_id: "nope", tool: "agenda", args: {} } }),
    );
    expect(toolBad.status).toBe(422);
    const toolName = await tool.POST(
      callRequest("/api/atlas/call/tool", {
        body: { call_id: "00000000-0000-4000-8000-0000000000c1", tool: "Bad-Name", args: {} },
      }),
    );
    expect(toolName.status).toBe(422);
  });

  it("413 over 64 KB (tool) and over 60 KB (transcript, end)", async () => {
    const big = "x".repeat(65 * 1024);
    const r = await tool.POST(callRequest("/api/atlas/call/tool", { body: big }));
    expect(r.status).toBe(413);
    expect((await r.json()).error.message).toBe("Pedido demasiado grande.");
    const t = await transcript.POST(
      callRequest("/api/atlas/call/transcript", { body: "y".repeat(61 * 1024) }),
    );
    expect(t.status).toBe(413);
    const e = await end.POST(callRequest("/api/atlas/call/end", { body: "z".repeat(61 * 1024) }));
    expect(e.status).toBe(413);
  });

  it("404 for an unknown call or hand-off (or a non-uuid id)", async () => {
    for (const route of ROUTES.filter((r) => r.name !== "token")) {
      const r = await route.call({});
      expect(r.status).toBe(404);
      expect((await r.json()).error.message).toBe("Chamada não encontrada.");
    }
    const notUuid = await handoff.GET(callRequest("/api/atlas/call/handoff/x"), ctx("../etc"));
    expect(notUuid.status).toBe(404);
    const remint = await token.POST(
      callRequest("/api/atlas/call/token", {
        body: { call_id: "00000000-0000-4000-8000-0000000000c9" },
      }),
    );
    expect(remint.status).toBe(404);
  });

  it("500 internal_error with the fixed sentence when the store throws (never its text)", async () => {
    deps.store.openCall = async () => {
      throw new Error("relation atlas_calls secret detail");
    };
    const r = await token.POST(callRequest("/api/atlas/call/token", { body: {} }));
    expect(r.status).toBe(500);
    const text = await r.text();
    expect(text).toContain("Erro interno.");
    expect(text).not.toContain("secret detail");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
});

describe("the main path through every route", () => {
  it("token → tool (read) → transcript → end; the sweep answers counts", async () => {
    const callId = await newCall();

    const read = await tool.POST(
      callRequest("/api/atlas/call/tool", {
        body: { call_id: callId, tool: "agenda", args: {}, fc_id: "fc1" },
      }),
    );
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ tool: "agenda", fc_id: "fc1", outcome: "result" });

    const t = await transcript.POST(
      callRequest("/api/atlas/call/transcript", {
        body: {
          call_id: callId,
          client_now: new Date().toISOString(),
          turns: [{ seq: 0, role: "user", text: "Que tenho hoje?", at: new Date().toISOString() }],
        },
      }),
    );
    expect(await t.json()).toEqual({ stored: 1, ignored: 0, truncated: false });

    const e = await end.POST(
      callRequest("/api/atlas/call/end", {
        body: {
          call_id: callId,
          client_now: new Date().toISOString(),
          end_reason: "hangup",
          usage: { input_tokens: 1000, output_tokens: 500 },
        },
      }),
    );
    const ended = await e.json();
    expect(ended.already_ended).toBe(false);
    expect(ended.call).toMatchObject({ id: callId, end_reason: "hangup", cost_estimated: false });
    await flush();
    expect(deps.store.ledger.has(callId)).toBe(true);

    vi.stubEnv("CRON_SECRET", "s3cret-s3cret-s3cret");
    const unauthorised = await cron.POST(
      new Request("http://localhost/api/cron/atlas-calls", { method: "POST" }),
    );
    expect(unauthorised.status).toBe(401);
    const sweep = await cron.POST(
      new Request("http://localhost/api/cron/atlas-calls", {
        method: "POST",
        headers: { "x-cron-secret": "s3cret-s3cret-s3cret" },
      }),
    );
    expect(sweep.status).toBe(200);
    expect(await sweep.json()).toEqual({ calls_swept: 0, handoffs_lost: 0, telegram_sent: 0 });
  });

  it("the cron route is 500 without CRON_SECRET configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const r = await cron.POST(
      new Request("http://localhost/api/cron/atlas-calls", {
        method: "POST",
        headers: { "x-cron-secret": "x" },
      }),
    );
    expect(r.status).toBe(500);
  });

  it("the token response never carries the Gemini key", async () => {
    const r = await token.POST(callRequest("/api/atlas/call/token", { body: {} }));
    const text = await r.text();
    expect(text).not.toContain(deps.config.apiKey!);
    expect(JSON.parse(text)).toMatchObject({
      model: "gemini-4-live",
      created: true,
      token: "auth_tokens/eph-123",
    });
  });
});
