/**
 * @vitest-environment node
 *
 * The three `/api/share/*` route wrappers: real handlers, real
 * in-memory repository, mocked dependency factory. Checks the things the
 * service tests cannot see: params plumbing, status/header mapping, and the
 * single structured log line.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hashShareToken } from "@/lib/crypto/hash";
import { generateShareToken } from "@/lib/crypto/tokens";
import { createRateLimiter } from "@/lib/ratelimit";
import {
  createMemoryShareRepository,
  makeShareLink,
  makeShareTask,
} from "@/lib/share/memory-repository";
import type { ShareDeps } from "@/lib/share/service";

const state = vi.hoisted(() => ({ deps: null as ShareDeps | null, throwOnBuild: false }));

vi.mock("@/lib/share/deps", () => ({
  createShareDeps: (): ShareDeps => {
    if (state.throwOnBuild)
      throw new Error("Missing environment variable SUPABASE_SERVICE_ROLE_KEY");
    if (!state.deps) throw new Error("test deps not set");
    return state.deps;
  },
}));

const { GET } = await import("./[token]/route");
const { POST: COMPLETE } = await import("./[token]/tasks/[id]/complete/route");
const { POST: NOTE } = await import("./[token]/tasks/[id]/note/route");

const PEPPER = "route-test-pepper";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const TOKEN = generateShareToken();

let repo: ReturnType<typeof createMemoryShareRepository>;
let link: ReturnType<typeof makeShareLink>;
let task: ReturnType<typeof makeShareTask>;
let logs: string[];

function context(params: Record<string, string>) {
  return { params: Promise.resolve(params) } as never;
}

function request(method: "GET" | "POST", body?: unknown): Request {
  return new Request("http://localhost/api/share/x", {
    method,
    headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.50" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  link = makeShareLink({ scope: "project", project_id: PROJECT, label: "Obra" });
  task = makeShareTask({ project_id: PROJECT, title: "Medir a sala" });
  repo = createMemoryShareRepository({
    links: [{ link, token_hash: hashShareToken(TOKEN, PEPPER) }],
    tasks: [task],
    projects: [{ id: PROJECT, name: "Fennimoor Ferries" }],
  });

  state.throwOnBuild = false;
  state.deps = {
    repo,
    pepper: PEPPER,
    now: () => new Date("2026-09-16T10:00:00.000Z"),
    limiter: createRateLimiter(),
  };

  logs = [];
  vi.spyOn(console, "info").mockImplementation((line: unknown) => {
    logs.push(String(line));
  });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    logs.push(String(line));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/share/[token]", () => {
  it("returns the guest view and the no-index headers", async () => {
    const response = await GET(request("GET"), context({ token: TOKEN }));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ label: "Obra", can_complete: true });
  });

  it("404s on an unknown token", async () => {
    const response = await GET(request("GET"), context({ token: generateShareToken() }));
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
  });

  it("410s on a revoked link", async () => {
    link.revoked_at = "2026-09-01T00:00:00.000Z";
    const response = await GET(request("GET"), context({ token: TOKEN }));
    expect(response.status).toBe(410);
    expect(await response.json()).toMatchObject({ error: { code: "gone" } });
  });

  it("writes one log line carrying the link id and never the token", async () => {
    await GET(request("GET"), context({ token: TOKEN }));

    expect(logs).toHaveLength(1);
    const line = JSON.parse(logs[0] ?? "{}") as Record<string, unknown>;
    expect(line).toMatchObject({ event: "share.view", status: 200, link_id: link.id });
    expect(logs[0]).not.toContain(TOKEN);
  });

  it("reduces a missing-env throw to the standard 500 envelope", async () => {
    state.throwOnBuild = true;
    const response = await GET(request("GET"), context({ token: TOKEN }));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "internal_error", message: "Internal error" },
    });
  });
});

describe("POST /api/share/[token]/tasks/[id]/complete", () => {
  it("completes the task and records the guest event", async () => {
    const response = await COMPLETE(
      request("POST", { done: true }),
      context({ token: TOKEN, id: task.id }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "done" });
    expect(repo.state.events[0]).toMatchObject({
      type: "guest.completed",
      actor: `guest:${link.id}`,
    });
  });

  it("404s for a task outside the link scope", async () => {
    const other = makeShareTask({ project_id: "22222222-2222-4222-8222-222222222222" });
    repo.state.tasks.push(other);

    const response = await COMPLETE(
      request("POST", { done: true }),
      context({ token: TOKEN, id: other.id }),
    );
    expect(response.status).toBe(404);
  });

  it("404s for a bad token — an unauthenticated guest gets no signal", async () => {
    const response = await COMPLETE(
      request("POST", { done: true }),
      context({ token: "!!!not-a-token!!!", id: task.id }),
    );
    expect(response.status).toBe(404);
    expect(repo.state.tasks[0]?.status).toBe("todo");
  });

  it("403s when the link cannot complete", async () => {
    link.can_complete = false;
    const response = await COMPLETE(
      request("POST", { done: true }),
      context({ token: TOKEN, id: task.id }),
    );
    expect(response.status).toBe(403);
  });

  it("422s on a body that does not match the contract", async () => {
    const response = await COMPLETE(
      request("POST", { done: "sim" }),
      context({ token: TOKEN, id: task.id }),
    );
    expect(response.status).toBe(422);
  });
});

describe("POST /api/share/[token]/tasks/[id]/note", () => {
  it("stores the note as a guest.note event", async () => {
    const response = await NOTE(
      request("POST", { note: "a porta estava fechada" }),
      context({ token: TOKEN, id: task.id }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(repo.state.events[0]).toMatchObject({
      type: "guest.note",
      payload: { note: "a porta estava fechada" },
    });
  });

  it("422s on an empty note", async () => {
    const response = await NOTE(
      request("POST", { note: "" }),
      context({ token: TOKEN, id: task.id }),
    );
    expect(response.status).toBe(422);
    expect(repo.state.events).toHaveLength(0);
  });

  it("404s on an unknown token", async () => {
    const response = await NOTE(
      request("POST", { note: "olá" }),
      context({ token: generateShareToken(), id: task.id }),
    );
    expect(response.status).toBe(404);
  });
});
