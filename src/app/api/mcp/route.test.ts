/**
 * @vitest-environment node
 *
 * The /api/mcp route file: real handler, mocked dependency factory. Wiring, the one log
 * line per request (no key in it), GET/DELETE 405, and a missing environment.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";
import { createMcpGuardState } from "@/lib/mcp/guard";
import type { McpRpc } from "@/lib/mcp/rpc";
import type { McpDeps } from "@/lib/mcp/server";
import { createRateLimiter } from "@/lib/ratelimit";

const state = vi.hoisted(() => ({ deps: null as McpDeps | null, throwOnBuild: false, built: 0 }));

vi.mock("@/lib/mcp/deps", () => ({
  createMcpDeps: (): McpDeps => {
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
const PROJECT = "11111111-1111-4111-8111-111111111111";

let logs: string[];
let errorLogs: string[];

function rpc(): McpRpc {
  return {
    session: async (args) =>
      args.keyHash === KEY_HASH
        ? {
            ok: true,
            session: {
              keyPrefix: KEY.slice(0, 8),
              mandateId: "55555555-5555-4555-8555-555555555555",
              agentId: "66666666-6666-4666-8666-666666666666",
              agentSlug: "builder-1",
              role: "builder",
              capabilities: ["project.read", "task.read"],
              expiresAt: "2026-12-10T00:00:00.000Z",
              projects: [{ id: PROJECT, slug: "torrelume", name: "torrelume" }],
            },
          }
        : { ok: false, reason: "unknown_key" },
    call: async () => ({ ok: true, tasks: [], count: 0, total: 0 }),
    audit: async () => undefined,
    shownAmounts: async () => [],
  };
}

function mcpPost(body: unknown, auth = `Bearer ${KEY}`): Request {
  return new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: {
      authorization: auth,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  state.deps = {
    rpc: rpc(),
    limiter: createRateLimiter(),
    guard: createMcpGuardState(),
    now: () => Date.now(),
    version: "0.1.0",
    allowedOrigins: [],
  };
  state.throwOnBuild = false;
  state.built = 0;
  logs = [];
  errorLogs = [];
  vi.spyOn(console, "info").mockImplementation((line: string) => void logs.push(line));
  vi.spyOn(console, "error").mockImplementation((line: string) => void errorLogs.push(line));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("POST /api/mcp", () => {
  it("answers a tool call and writes one log line with the mandate, never the key", async () => {
    const response = await route.POST(
      mcpPost({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "task_list", arguments: { project_id: PROJECT } },
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { isError: boolean } };
    expect(body.result.isError).toBe(false);
    expect(logs).toHaveLength(1);
    const line = JSON.parse(logs[0] ?? "{}") as Record<string, unknown>;
    expect(line).toMatchObject({
      event: "mcp",
      route: "mcp",
      status: 200,
      tool: "task_list",
      agent: "builder-1",
      mandate_id: "55555555-5555-4555-8555-555555555555",
    });
    expect(logs[0]).not.toContain(KEY);
    expect(logs[0]).not.toContain(KEY_HASH);
  });

  it("a refused key is a warn line without the key", async () => {
    const other = generateApiKey();
    const response = await route.POST(
      mcpPost({ jsonrpc: "2.0", id: 1, method: "ping" }, `Bearer ${other}`),
    );
    expect(response.status).toBe(401);
    expect(logs.join("\n")).not.toContain(other);
    expect(JSON.parse(logs[0] ?? "{}")).toMatchObject({ level: "warn", reason: "unknown_key" });
  });

  it("a missing environment is a JSON-RPC internal error, not a stack trace", async () => {
    state.throwOnBuild = true;
    const response = await route.POST(mcpPost({ jsonrpc: "2.0", id: 1, method: "ping" }));
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({
      jsonrpc: "2.0",
      error: { code: -32603, message: "Internal error" },
    });
    expect(text).not.toContain("SUPABASE");
  });
});

describe("GET and DELETE /api/mcp", () => {
  it.each(["GET", "DELETE"] as const)(
    "%s → 405, Allow: POST, no dependency built",
    async (method) => {
      const response = await route[method](new Request("http://localhost/api/mcp", { method }));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
      expect(state.built).toBe(0);
    },
  );
});
