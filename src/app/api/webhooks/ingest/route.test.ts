/**
 * @vitest-environment node
 *
 * The route wrapper: real `handleIngest`, mocked dependency factory.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";
import { createMemoryIngestRepository } from "@/lib/ingest/memory-repository";
import type { IngestDeps } from "@/lib/ingest/service";

const state = vi.hoisted(() => ({ deps: null as IngestDeps | null, throwOnBuild: false }));

vi.mock("@/lib/ingest/deps", () => ({
  createIngestDeps: (): IngestDeps => {
    if (state.throwOnBuild)
      throw new Error("Missing environment variable SUPABASE_SERVICE_ROLE_KEY");
    if (!state.deps) throw new Error("test deps not set");
    return state.deps;
  },
}));

const { POST } = await import("./route");

const KEY = generateApiKey();
const KEY_HASH = hashApiKey(KEY);

let repo: ReturnType<typeof createMemoryIngestRepository>;
let logs: string[];
let errorLogs: string[];

beforeEach(() => {
  repo = createMemoryIngestRepository({
    projects: [{ id: "11111111-1111-4111-8111-111111111111", slug: "torrelume" }],
  });
  state.throwOnBuild = false;
  state.deps = {
    repo,
    now: () => new Date("2026-09-16T10:00:00.000Z"),
    lookupApiKey: (hash) =>
      hash === KEY_HASH
        ? {
            id: "44444444-4444-4444-8444-444444444444",
            name: "n8n",
            scopes: ["ingest"],
            revoked_at: null,
            suspended_at: null,
            agent_id: null,
          }
        : null,
  };
  logs = [];
  errorLogs = [];
  vi.spyOn(console, "info").mockImplementation((line: unknown) => {
    logs.push(String(line));
  });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    errorLogs.push(String(line));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function request(body: unknown, auth: string | null = `Bearer ${KEY}`): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (auth !== null) headers.set("authorization", auth);
  return new Request("http://localhost/api/webhooks/ingest", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("POST /api/webhooks/ingest", () => {
  it("creates a task and logs one structured line", async () => {
    const response = await POST(
      request({ type: "task.create", task: { title: "From n8n", project: "torrelume" } }),
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as { task_id: string };
    expect(body.task_id).toBe(repo.state.tasks[0]?.id);

    expect(logs).toHaveLength(1);
    const line = JSON.parse(logs[0] ?? "{}") as Record<string, unknown>;
    expect(line).toMatchObject({
      route: "ingest",
      status: 201,
      type: "task.create",
      source: "n8n",
    });
    expect(typeof line["duration"]).toBe("number");
  });

  it("returns the error envelope for an unauthenticated call", async () => {
    const response = await POST(request({ type: "note", note_md: "x" }, null));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: { code: "unauthorized", message: "Missing or malformed API key" },
    });
  });

  it("never leaks a stack trace when the dependencies cannot be built", async () => {
    state.throwOnBuild = true;
    const response = await POST(request({ type: "note", note_md: "x" }));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "internal_error", message: "Internal error" },
    });
    // An unexpected throw logs once, to stderr only.
    expect(logs).toHaveLength(0);
    expect(errorLogs).toHaveLength(1);
    expect(errorLogs[0]).toContain("internal_error");
  });
});
