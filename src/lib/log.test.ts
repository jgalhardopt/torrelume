/**
 * @vitest-environment node
 *
 * `log`, `redactObject` and `withRequestLog`.
 */
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { log, redactObject, withRequestLog } from "./log";

let infoLines: string[];
let errorLines: string[];

beforeEach(() => {
  infoLines = [];
  errorLines = [];
  vi.spyOn(console, "info").mockImplementation((line: unknown) => {
    infoLines.push(String(line));
  });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    errorLines.push(String(line));
  });
  delete process.env.LOG_LEVEL;
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.LOG_LEVEL;
});

function lastInfo(): Record<string, unknown> {
  return JSON.parse(infoLines[infoLines.length - 1] ?? "{}") as Record<string, unknown>;
}

function lastError(): Record<string, unknown> {
  return JSON.parse(errorLines[errorLines.length - 1] ?? "{}") as Record<string, unknown>;
}

describe("redactObject", () => {
  it("redacts a field whose name looks like a secret, at any nesting depth", () => {
    const out = redactObject({
      apiKey: "sk-live-123",
      Authorization: "Bearer xyz",
      user_token: "abc",
      password: "hunter2",
      nested: { secret: "hidden", ok: "fine" },
      list: [{ token: "in-a-list" }, "plain"],
    });

    expect(out).toEqual({
      apiKey: "[redacted]",
      Authorization: "[redacted]",
      user_token: "[redacted]",
      password: "[redacted]",
      nested: { secret: "[redacted]", ok: "fine" },
      list: [{ token: "[redacted]" }, "plain"],
    });
  });

  it("redacts a gsk_ value wherever it appears, even under an innocuous key", () => {
    const out = redactObject({
      message: "used key gsk_abcDEF123_-45 to call the API",
      detail: { note: "gsk_anotherOne99" },
    });

    expect(out["message"]).toBe("used key [redacted] to call the API");
    expect((out["detail"] as Record<string, unknown>)["note"]).toBe("[redacted]");
  });

  it.each([
    ["an OpenAI-style key", `Incorrect API key: sk-proj-${"a1B2".repeat(6)}`],
    ["a Google key", `AIza${"Sy0-".repeat(9)} is invalid`],
    ["a GitHub token", `ghp_${"x1Y2".repeat(9)}`],
    ["a Supabase secret", `sb_secret_${"q9".repeat(10)}`],
    ["a JWT", `eyJ${"hbGc".repeat(4)}.eyJ${"zdWI".repeat(4)}.${"sig_".repeat(6)}`],
    [
      "a Telegram bot token",
      `https://api.telegram.org/bot123456789:${"AbC-".repeat(9)}/sendMessage`,
    ],
    ["a bearer header", "sent Authorization: Bearer abcdef0123456789"],
    ["a query parameter", "GET https://api.example.com/v1?key=abc123&x=1"],
    ["a password in a URL", `postgres://app:${"hunter2"}@db:5432/app`],
  ])("redacts %s inside a message", (_label, message) => {
    const out = String(redactObject({ message })["message"]);
    expect(out).toContain("[redacted]");
    expect(out).not.toMatch(
      /a1B2a1B2|Sy0-Sy0|x1Y2x1Y2|q9q9q9|sig_sig_|AbC-AbC|abcdef01|abc123|hunter2/,
    );
  });

  it("does not mistake ordinary text for a credential", () => {
    const text =
      "task sk-12 at 2026-12-26T10:00:00Z, https://app.example.com:3000/x?tokens=3, 18:30:00, bearer of news";
    expect(redactObject({ text })["text"]).toBe(text);
  });

  it("leaves ordinary fields untouched", () => {
    const out = redactObject({ route: "ingest", status: 201, count: 3, ok: true, when: null });
    expect(out).toEqual({ route: "ingest", status: 201, count: 3, ok: true, when: null });
  });
});

describe("log", () => {
  it("writes info and warn to console.info as one JSON line with ts/level/event", () => {
    log("info", "ingest", { route: "ingest", status: 201 });
    log("warn", "ingest", { route: "ingest", status: 400 });

    expect(infoLines).toHaveLength(2);
    expect(lastInfo()).toMatchObject({ level: "warn", event: "ingest", status: 400 });
    expect(typeof lastInfo()["ts"]).toBe("string");
    expect(errorLines).toHaveLength(0);
  });

  it("writes error to console.error, never console.info", () => {
    log("error", "ingest", { route: "ingest", status: 500 });

    expect(errorLines).toHaveLength(1);
    expect(infoLines).toHaveLength(0);
    expect(lastError()).toMatchObject({ level: "error", event: "ingest", status: 500 });
  });

  it("redacts fields before writing", () => {
    log("info", "auth", { apiKey: "gsk_secretvalue" });
    expect(lastInfo()["apiKey"]).toBe("[redacted]");
  });

  it("defaults LOG_LEVEL to info: debug is suppressed, info is not", () => {
    log("debug", "noisy", {});
    log("info", "audible", {});

    expect(infoLines).toHaveLength(1);
    expect(lastInfo()).toMatchObject({ event: "audible" });
  });

  it("honours LOG_LEVEL=warn by suppressing info", () => {
    process.env.LOG_LEVEL = "warn";
    log("info", "quiet", {});
    log("warn", "loud", {});

    // The suppressed "quiet" line never writes; "loud" still routes through
    // console.info per the info/warn -> stdout split.
    expect(infoLines).toHaveLength(1);
    expect(lastInfo()).toMatchObject({ level: "warn", event: "loud" });
    expect(errorLines).toHaveLength(0);
  });

  it("honours LOG_LEVEL=debug by allowing debug through", () => {
    process.env.LOG_LEVEL = "debug";
    log("debug", "trace", { step: 1 });

    expect(infoLines).toHaveLength(1);
    expect(lastInfo()).toMatchObject({ level: "debug", event: "trace", step: 1 });
  });

  it("honours LOG_LEVEL=error by suppressing everything but error", () => {
    process.env.LOG_LEVEL = "error";
    log("warn", "ignored", {});
    log("error", "kept", {});

    expect(infoLines).toHaveLength(0);
    expect(errorLines).toHaveLength(1);
  });
});

describe("n8n forwarding", () => {
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 200 }),
  );

  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    delete process.env.N8N_ERROR_WEBHOOK_URL;
    delete process.env.N8N_ERROR_WEBHOOK_SECRET;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.N8N_ERROR_WEBHOOK_URL;
    delete process.env.N8N_ERROR_WEBHOOK_SECRET;
  });

  it("forwards an error line with the secret header", async () => {
    process.env.N8N_ERROR_WEBHOOK_URL = "https://n8n.test/webhook/torrelume-error";
    process.env.N8N_ERROR_WEBHOOK_SECRET = "log-secret";

    log("error", "ingest", { route: "ingest", message: "boom" });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const call = fetchMock.mock.calls[0];
    expect(call?.[0]).toBe("https://n8n.test/webhook/torrelume-error");
    const headers = (call?.[1] as RequestInit).headers as Record<string, string>;
    expect(headers["x-torrelume-log-secret"]).toBe("log-secret");
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toMatchObject({
      event: "ingest",
      message: "boom",
    });
  });

  it("does not forward info/warn, and does nothing without a URL", async () => {
    process.env.N8N_ERROR_WEBHOOK_URL = "https://n8n.test/webhook/torrelume-error";
    log("warn", "ingest", {});
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();

    delete process.env.N8N_ERROR_WEBHOOK_URL;
    log("error", "ingest", {});
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("withRequestLog", () => {
  it("logs one line and returns the handler's response on success", async () => {
    const handler = vi.fn(async (request: Request) => ({
      response: NextResponse.json({ ok: true }, { status: 200 }),
      fields: { source: "n8n", method: request.method },
    }));
    const wrapped = withRequestLog("ingest", handler);

    const response = await wrapped(new Request("http://localhost/api/webhooks/ingest"));

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
    expect(infoLines).toHaveLength(1);
    expect(errorLines).toHaveLength(0);
    expect(lastInfo()).toMatchObject({
      route: "ingest",
      event: "ingest",
      status: 200,
      source: "n8n",
    });
    expect(typeof lastInfo()["duration"]).toBe("number");
    expect(typeof lastInfo()["request_id"]).toBe("string");
  });

  it("catches an unexpected throw, returns the generic 500 envelope, and logs the stack to stderr only", async () => {
    const handler = vi.fn(async (request: Request) => {
      void request;
      throw new Error("db is down");
    });
    const wrapped = withRequestLog("monitor", handler);

    const response = await wrapped(new Request("http://localhost/api/jarvis/monitor"));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "internal_error", message: "Internal error" },
    });
    expect(infoLines).toHaveLength(0);
    expect(errorLines).toHaveLength(1);
    expect(lastError()).toMatchObject({
      level: "error",
      route: "monitor",
      status: 500,
      error: "internal_error",
      message: "db is down",
    });
    expect(typeof lastError()["stack"]).toBe("string");
  });

  it("propagates the caller's x-request-id header", async () => {
    const handler = vi.fn(async (request: Request) => ({
      response: NextResponse.json({ ok: true }, { headers: { "x-echo": request.method } }),
    }));
    const wrapped = withRequestLog("ingest", handler);

    await wrapped(new Request("http://localhost/x", { headers: { "x-request-id": "req-123" } }));

    expect(lastInfo()["request_id"]).toBe("req-123");
  });

  it("generates a request id when the caller sends none, different on each call", async () => {
    const handler = vi.fn(async (request: Request) => ({
      response: NextResponse.json({ ok: true }, { headers: { "x-echo": request.method } }),
    }));
    const wrapped = withRequestLog("ingest", handler);

    await wrapped(new Request("http://localhost/x"));
    const first = lastInfo()["request_id"];
    await wrapped(new Request("http://localhost/x"));
    const second = lastInfo()["request_id"];

    expect(typeof first).toBe("string");
    expect(first).not.toBe(second);
  });

  it("keeps a zero-argument handler zero-argument (health probe compatibility)", async () => {
    const wrapped = withRequestLog("health", async () => ({
      response: NextResponse.json({ status: "ok" }),
    }));

    expect(wrapped.length).toBe(0);
    const response = await wrapped();
    expect(response.status).toBe(200);
    expect(typeof lastInfo()["request_id"]).toBe("string");
  });
});
