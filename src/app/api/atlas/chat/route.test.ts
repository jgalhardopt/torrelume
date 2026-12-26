// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetRateLimit } from "@/lib/ratelimit";
import {
  ADMIN,
  ATLAS_KEY,
  atlasRequest,
  fakeHermes,
  jsonResponse,
  readChatEvents,
  sseBody,
  stubAtlasEnv,
  type UpstreamCall,
} from "@/test/atlas";

const getAdminUser = vi.fn();
const getSessionUser = vi.fn();
vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getSessionUser }));
vi.mock("@/lib/log", async (original) => ({
  ...(await original<typeof import("@/lib/log")>()),
  log: vi.fn(),
}));

const { POST } = await import("./route");

const SENTINEL = "SENTINEL_SECRET_rm_-rf";

const chat = (body: unknown, extra: Parameters<typeof atlasRequest>[1] = {}) =>
  POST(atlasRequest("/api/atlas/chat", { method: "POST", body, ...extra }));

const sessionCreated = () =>
  jsonResponse(
    {
      object: "hermes.session",
      session: {
        id: "api_1700000001_a1b2c3d4",
        title: "torrelume · 7 dez 2026, 23:10",
        source: "api_server",
      },
    },
    201,
  );

const HAPPY_FRAMES = [
  ["run.started", { run_id: "run_1" }],
  ["message.started", { message: { id: "m1", role: "assistant" } }],
  ["assistant.commentary", { text: SENTINEL }],
  [
    "tool.started",
    {
      tool_name: "terminal",
      tool_call_id: "call_1",
      args: { command: SENTINEL },
      preview: SENTINEL,
    },
  ],
  ["tool.progress", { tool_name: "terminal", preview: SENTINEL }],
  ["tool.completed", { tool_name: "terminal", tool_call_id: "call_1", result: SENTINEL }],
  [
    "approval.request",
    {
      run_id: "run_1",
      request_id: "req_1",
      choices: ["once", "session", "always", "deny"],
      command: "rm tmp",
      description: "Apagar",
    },
  ],
  ["assistant.delta", { message_id: "m1", delta: "Olá, " }],
  ["assistant.delta", { message_id: "m1", delta: "Alex." }],
  ["something.new", { secret: SENTINEL }],
  ["assistant.completed", { content: SENTINEL }],
  ["run.completed", { usage: { tokens: 1 } }],
] as const;

function routeHermes(stream: (call: UpstreamCall, init: RequestInit) => Response) {
  return fakeHermes((call, init) => {
    if (call.method === "POST" && call.path === "/api/sessions") return sessionCreated();
    if (call.path.endsWith("/chat/stream")) return stream(call, init);
    if (call.path.startsWith("/v1/runs/")) return jsonResponse({ ok: true });
    return jsonResponse({ error: "unexpected" }, 500);
  });
}

beforeEach(() => {
  resetRateLimit();
  stubAtlasEnv();
  getAdminUser.mockResolvedValue(ADMIN);
  getSessionUser.mockResolvedValue(ADMIN);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("POST /api/atlas/chat — gate", () => {
  it("401 without a session", async () => {
    getAdminUser.mockResolvedValue(null);
    getSessionUser.mockResolvedValue(null);
    const { calls } = fakeHermes(() => jsonResponse({}));
    const response = await chat({ message: "olá" });
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("unauthenticated");
    expect(calls).toHaveLength(0);
  });

  it("403 for a signed-in non-admin", async () => {
    getAdminUser.mockResolvedValue(null);
    getSessionUser.mockResolvedValue({ id: "u2", email: "guest@x.test" });
    const response = await chat({ message: "olá" });
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("forbidden");
  });

  it("401 otp_required when the OTP mark is missing or stale", async () => {
    for (const otpAt of [null, Date.now() - 8 * 24 * 60 * 60 * 1000]) {
      const response = await chat({ message: "olá" }, { otpAt });
      expect(response.status).toBe(401);
      expect((await response.json()).error.code).toBe("otp_required");
    }
  });

  it("403 for a cross-site request", async () => {
    const response = await chat(
      { message: "olá" },
      { headers: { "sec-fetch-site": "cross-site" } },
    );
    expect(response.status).toBe(403);
    expect(getAdminUser).not.toHaveBeenCalled();
  });

  it("422 for invalid bodies and unsafe session ids", async () => {
    fakeHermes(() => jsonResponse({}));
    for (const body of [
      {},
      { message: "" },
      { message: "   " },
      { message: "x".repeat(8001) },
      { message: "a", session_id: "../etc" },
    ]) {
      const response = await chat(body);
      expect(response.status).toBe(422);
      expect((await response.json()).error.code).toBe("validation_failed");
    }
    const notJson = await POST(
      atlasRequest("/api/atlas/chat", {
        method: "POST",
        body: "message=hi",
        headers: { "content-type": "application/x-www-form-urlencoded" },
      }),
    );
    expect(notJson.status).toBe(422);
  });

  it("429 after 10 messages a minute", async () => {
    routeHermes(() => new Response(sseBody([["run.completed", {}]])));
    for (let i = 0; i < 10; i += 1) {
      const response = await chat({ message: `m${i}`, session_id: "api_1_a" });
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
    const blocked = await chat({ message: "again", session_id: "api_1_a" });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toMatch(/^\d+$/);
    expect((await blocked.json()).error.code).toBe("rate_limited");
  });
});

describe("POST /api/atlas/chat — upstream failures before the stream", () => {
  it("502 'Atlas mal configurado' when Hermes refuses the key", async () => {
    fakeHermes(() =>
      jsonResponse({ error: { code: "gateway_auth_failed", message: SENTINEL } }, 401),
    );
    const response = await chat({ message: "olá" });
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body.error).toEqual({ code: "atlas_misconfigured", message: "Atlas mal configurado." });
    expect(JSON.stringify(body)).not.toContain(SENTINEL);
  });

  it("502 when the env is missing, with no upstream call", async () => {
    vi.stubEnv("ATLAS_API_KEY", "");
    const { calls } = fakeHermes(() => jsonResponse({}));
    const response = await chat({ message: "olá" });
    expect(response.status).toBe(502);
    expect(calls).toHaveLength(0);
  });

  it("503 'Atlas offline' when the connection is refused", async () => {
    fakeHermes(() => {
      throw new TypeError("fetch failed: connect ECONNREFUSED 192.0.2.10:8642");
    });
    const response = await chat({ message: "olá" });
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.error).toEqual({ code: "atlas_offline", message: "Atlas offline." });
    expect(JSON.stringify(body)).not.toContain("192.0.2");
  });

  it("503 when the stream endpoint answers 5xx", async () => {
    routeHermes(() => jsonResponse({ error: SENTINEL }, 500));
    const response = await chat({ message: "olá" });
    expect(response.status).toBe(503);
  });

  it("404 for a session Hermes does not know", async () => {
    routeHermes(() => jsonResponse({ error: "no" }, 404));
    const response = await chat({ message: "olá", session_id: "api_9_z" });
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe("not_found");
  });
});

describe("POST /api/atlas/chat — stream", () => {
  it("creates a torrelume session and re-emits only the whitelisted events", async () => {
    const { calls } = routeHermes(() => new Response(sseBody(HAPPY_FRAMES)));
    const response = await chat({ message: "  Olá Atlas  " });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("x-accel-buffering")).toBe("no");

    const { events, raw } = await readChatEvents(response);
    expect(events).toEqual([
      { type: "session", id: "api_1700000001_a1b2c3d4", title: "7 dez 2026, 23:10", created: true },
      { type: "run", run_id: "run_1" },
      { type: "tool", name: "terminal", status: "started", id: "call_1" },
      { type: "tool", name: "terminal", status: "completed", id: "call_1" },
      {
        type: "approval",
        run_id: "run_1",
        request_id: "req_1",
        command: "rm tmp",
        description: "Apagar",
        choices: ["once", "deny"],
      },
      { type: "delta", text: "Olá, ", message_id: "m1" },
      { type: "delta", text: "Alex.", message_id: "m1" },
      { type: "done", status: "completed" },
    ]);
    expect(raw).not.toContain(SENTINEL);
    expect(raw).not.toContain(ATLAS_KEY);
    expect(raw).not.toContain("keep-alive");

    const create = calls[0]!;
    expect(create.path).toBe("/api/sessions");
    expect(create.body).toMatchObject({ source: "api_server" });
    expect(String((create.body as { title: string }).title)).toMatch(
      /^torrelume · \d{1,2} [a-z]{3} \d{4}, \d{2}:\d{2}$/,
    );
    expect(create.headers.get("authorization")).toBe(`Bearer ${ATLAS_KEY}`);

    const stream = calls[1]!;
    expect(stream.path).toBe("/api/sessions/api_1700000001_a1b2c3d4/chat/stream");
    expect(stream.body).toEqual({ message: "Olá Atlas" });
    expect(calls.some((c) => c.path.includes("/stop"))).toBe(false);
  });

  it("continues an existing session without creating one", async () => {
    const { calls } = routeHermes(
      () =>
        new Response(
          sseBody([
            ["run.started", { run_id: "r2" }],
            ["run.cancelled", {}],
          ]),
        ),
    );
    const { events } = await readChatEvents(await chat({ message: "mais", session_id: "api_1_a" }));
    expect(events[0]).toEqual({ type: "session", id: "api_1_a", title: null, created: false });
    expect(events.at(-1)).toEqual({ type: "done", status: "cancelled" });
    expect(calls.map((c) => c.path)).toEqual(["/api/sessions/api_1_a/chat/stream"]);
  });

  it("ends with a fixed error on run.failed", async () => {
    routeHermes(
      () =>
        new Response(
          sseBody([
            ["run.started", { run_id: "r3" }],
            ["run.failed", { error: SENTINEL }],
          ]),
        ),
    );
    const { events, raw } = await readChatEvents(
      await chat({ message: "x", session_id: "api_1_a" }),
    );
    expect(events.at(-1)).toEqual({
      type: "error",
      code: "run_failed",
      message: "O Atlas não conseguiu concluir o pedido.",
    });
    expect(raw).not.toContain(SENTINEL);
  });

  it("stops the run upstream when the client aborts", async () => {
    const client = new AbortController();
    const { calls } = routeHermes(
      (_call, init) =>
        new Response(
          sseBody(
            [
              ["run.started", { run_id: "run_42" }],
              ["assistant.delta", { delta: "a" }],
            ],
            { hang: true, signal: init.signal },
          ),
        ),
    );
    const response = await chat(
      { message: "longo", session_id: "api_1_a" },
      { signal: client.signal },
    );
    const reader = response.body!.getReader();
    const dec = new TextDecoder();
    let seen = "";
    while (!seen.includes("event: delta")) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += dec.decode(value);
    }
    client.abort();
    await vi.waitFor(() => expect(calls.some((c) => c.path === "/v1/runs/run_42/stop")).toBe(true));
    expect(calls.filter((c) => c.path === "/v1/runs/run_42/stop")).toHaveLength(1);
    const stop = calls.find((c) => c.path === "/v1/runs/run_42/stop")!;
    expect(stop.method).toBe("POST");
    expect(stop.headers.get("authorization")).toBe(`Bearer ${ATLAS_KEY}`);
  });

  it("does not open the stream when the client left while the session was being created", async () => {
    const client = new AbortController();
    const { calls } = fakeHermes((call) => {
      if (call.method === "POST" && call.path === "/api/sessions") {
        client.abort(); // the tab closes while Hermes creates the session
        return sessionCreated();
      }
      if (call.method === "DELETE") return jsonResponse({ ok: true });
      return new Response(sseBody([["run.started", { run_id: "run_44" }]], { hang: true }));
    });
    const response = await chat({ message: "x" }, { signal: client.signal });
    expect(response.status).toBe(499);
    expect(calls.some((c) => c.path.endsWith("/chat/stream"))).toBe(false);
    // The session it just made is empty and nobody will see its id: it is deleted, not left behind.
    const deleted = calls.filter((c) => c.method === "DELETE");
    expect(deleted.map((c) => c.path)).toEqual(["/api/sessions/api_1700000001_a1b2c3d4"]);
    expect(deleted[0]!.headers.get("authorization")).toBe(`Bearer ${ATLAS_KEY}`);
  });

  it("still answers 499 when deleting that empty session fails", async () => {
    const client = new AbortController();
    const { calls } = fakeHermes((call) => {
      if (call.method === "POST" && call.path === "/api/sessions") {
        client.abort();
        return sessionCreated();
      }
      if (call.method === "DELETE") return jsonResponse({ error: "boom" }, 500);
      return jsonResponse({ error: "unexpected" }, 500);
    });
    const response = await chat({ message: "x" }, { signal: client.signal });
    expect(response.status).toBe(499);
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
    expect(calls.some((c) => c.path.endsWith("/chat/stream"))).toBe(false);
  });

  it("never deletes an existing session when the client left before the stream opened", async () => {
    const client = new AbortController();
    client.abort();
    const { calls } = fakeHermes(() => jsonResponse({ error: "unexpected" }, 500));
    const response = await chat({ message: "x", session_id: "api_1_a" }, { signal: client.signal });
    expect(response.status).toBe(499);
    expect(calls).toHaveLength(0);
  });

  it("stops the run when the response body is cancelled", async () => {
    const { calls } = routeHermes(
      (_call, init) =>
        new Response(
          sseBody([["run.started", { run_id: "run_43" }]], { hang: true, signal: init.signal }),
        ),
    );
    const response = await chat({ message: "x", session_id: "api_1_a" });
    const reader = response.body!.getReader();
    const dec = new TextDecoder();
    let seen = "";
    while (!seen.includes("event: run")) seen += dec.decode((await reader.read()).value);
    await reader.cancel();
    await vi.waitFor(() => expect(calls.some((c) => c.path === "/v1/runs/run_43/stop")).toBe(true));
  });
});
