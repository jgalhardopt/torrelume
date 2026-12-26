/**
 * @vitest-environment node
 *
 * The /api/hooks/claude-code route file: real handler, mocked dependency factory. Wiring,
 * the one log line per request (no key in it), other methods 405, and a missing environment.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClaudeHooksDeps } from "@/lib/claude-hooks/handler";
import type { ClaudeHooksRpc } from "@/lib/claude-hooks/rpc";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";
import { createMcpGuardState } from "@/lib/mcp/guard";
import { createRateLimiter } from "@/lib/ratelimit";

const state = vi.hoisted(() => ({
  deps: null as ClaudeHooksDeps | null,
  throwOnBuild: false,
  built: 0,
}));

vi.mock("@/lib/claude-hooks/deps", () => ({
  createClaudeHooksDeps: (): ClaudeHooksDeps => {
    state.built += 1;
    if (state.throwOnBuild)
      throw new Error("Missing environment variable SUPABASE_SERVICE_ROLE_KEY");
    if (!state.deps) throw new Error("test deps not set");
    return state.deps;
  },
}));

const route = await import("./route");

const KEY = generateApiKey();
const KEY_HASH = hashApiKey(KEY);
const SESSION = "0b7f6a52-3c1e-4d55-9a0e-1a2b3c4d5e6f";

let logs: string[];

function rpc(): ClaudeHooksRpc {
  const identity = {
    key_prefix: KEY.slice(0, 8),
    mandate_id: "55555555-5555-4555-8555-555555555555",
    agent_id: "66666666-6666-4666-8666-666666666666",
    agent_slug: "mac-alex",
  };
  return {
    sessionEvent: async (args) =>
      args.keyHash === KEY_HASH
        ? { ok: true, ...identity, event: args.event, session: { id: "s-1" } }
        : { ok: false, stage: "key", reason: "unknown_key" },
    subscriptionSample: async () => ({ ok: true, ...identity, recorded: true, duplicate: false }),
    audit: async () => undefined,
  };
}

function hookPost(body: unknown, auth = `Bearer ${KEY}`): Request {
  return new Request("http://localhost/api/hooks/claude-code", {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const start = { event: "session_start", session_id: SESSION, data: { cwd_name: "torrelume" } };

beforeEach(() => {
  state.deps = {
    rpc: rpc(),
    limiter: createRateLimiter(),
    guard: createMcpGuardState(),
    now: () => Date.now(),
    allowedOrigins: [],
  };
  state.throwOnBuild = false;
  state.built = 0;
  logs = [];
  vi.spyOn(console, "info").mockImplementation((line: string) => void logs.push(line));
  vi.spyOn(console, "error").mockImplementation((line: string) => void logs.push(line));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("POST /api/hooks/claude-code", () => {
  it("answers an event and writes one log line with the mandate and the event, never the key", async () => {
    const response = await route.POST(hookPost(start));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, event: "session_start", session_id: "s-1" });
    expect(logs).toHaveLength(1);
    const line = JSON.parse(logs[0] ?? "{}") as Record<string, unknown>;
    expect(line).toMatchObject({
      event: "hooks.claude_code",
      route: "hooks.claude_code",
      status: 200,
      hook_event: "session_start",
      agent: "mac-alex",
      mandate_id: "55555555-5555-4555-8555-555555555555",
    });
    expect(logs[0]).not.toContain(KEY);
    expect(logs[0]).not.toContain(KEY_HASH);
  });

  it("a refused key is a warn line without the key", async () => {
    const other = generateApiKey();
    const response = await route.POST(hookPost(start, `Bearer ${other}`));
    expect(response.status).toBe(401);
    expect(logs.join("\n")).not.toContain(other);
    expect(JSON.parse(logs[0] ?? "{}")).toMatchObject({ level: "warn", reason: "unknown_key" });
  });

  it("a missing environment is a plain 500, not a stack trace or a variable name", async () => {
    state.throwOnBuild = true;
    const response = await route.POST(hookPost(start));
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      ok: false,
      reason: "internal_error",
      message: "Internal error",
    });
    expect(text).not.toContain("SUPABASE");
  });
});

describe("other methods", () => {
  it.each(["GET", "PUT", "DELETE"] as const)(
    "%s → 405, Allow: POST, no dependency built",
    async (method) => {
      const response = await route[method](
        new Request("http://localhost/api/hooks/claude-code", { method }),
      );
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
      expect(state.built).toBe(0);
    },
  );
});
