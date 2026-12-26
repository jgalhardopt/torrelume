// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetRateLimit } from "@/lib/ratelimit";

const getAdminUser = vi.fn();
vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));

const { POST } = await import("./route");

const OK_ORIGIN = "https://torrelume.test";

function post(
  body: unknown,
  origin: string | null = OK_ORIGIN,
  raw?: string,
  forwarded = "203.0.113.9",
): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": forwarded,
  };
  if (origin !== null) headers.origin = origin;
  return new Request("http://localhost/api/log", {
    method: "POST",
    headers,
    body: raw ?? JSON.stringify(body),
  });
}

beforeEach(() => {
  resetRateLimit();
  getAdminUser.mockReset().mockResolvedValue({ id: "u1", email: "admin@example.com" });
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", OK_ORIGIN);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/log", () => {
  it("logs the owner's client error as one structured line and returns 204", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await POST(post({ level: "error", event: "window.error", message: "boom" }));

    expect(response.status).toBe(204);
    expect(spy).toHaveBeenCalledTimes(1);
    const line = JSON.parse(String(spy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(line).toMatchObject({
      level: "error",
      event: "client.error",
      client_event: "window.error",
      message: "boom",
    });
  });

  it("rejects a cross-origin caller before reading the body", async () => {
    expect((await POST(post({ event: "x" }, "https://evil.test"))).status).toBe(403);
  });

  it("422s on malformed JSON and on a payload without an event", async () => {
    expect((await POST(post({}, OK_ORIGIN, "{not json"))).status).toBe(422);
    expect((await POST(post({ event: "" }))).status).toBe(422);
  });

  it("413s on an oversized body", async () => {
    const response = await POST(post({ event: "x", message: "y".repeat(20_000) }));
    expect(response.status).toBe(413);
  });

  // The `Origin` header is the caller's to write, so an anonymous report must not become an alert.
  it("keeps an anonymous report out of the alert webhook, but in the log", async () => {
    vi.stubEnv("N8N_ERROR_WEBHOOK_URL", "https://n8n.test/hook");
    const fetchSpy = vi.fn(async () => new Response(null));
    vi.stubGlobal("fetch", fetchSpy);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const report = { level: "error", event: "window.error", message: "sign in at evil.test" };

    getAdminUser.mockResolvedValue(null);
    expect((await POST(post(report))).status).toBe(204);
    getAdminUser.mockRejectedValue(new Error("supabase is down"));
    expect((await POST(post(report))).status).toBe(204);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(JSON.parse(String(info.mock.calls[0]?.[0]))).toMatchObject({
      level: "warn",
      message: "sign in at evil.test",
    });

    getAdminUser.mockResolvedValue({ id: "u1", email: "admin@example.com" });
    await POST(post(report));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("limits by the address the proxy saw, not the one the caller claims", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const statuses: number[] = [];
    for (let index = 0; index < 31; index += 1) {
      const claimed = `198.51.100.${index}, 203.0.113.9`;
      statuses.push((await POST(post({ event: "x" }, OK_ORIGIN, undefined, claimed))).status);
    }
    expect(statuses.slice(0, 30).every((status) => status === 204)).toBe(true);
    expect(statuses[30]).toBe(429);
  });

  it("limits everyone together", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let last = 0;
    for (let index = 0; index <= 300; index += 1) {
      const from = `10.0.${Math.floor(index / 200)}.${(index % 200) + 1}`;
      last = (await POST(post({ event: "x" }, OK_ORIGIN, undefined, from))).status;
    }
    expect(last).toBe(429);
  });
});
