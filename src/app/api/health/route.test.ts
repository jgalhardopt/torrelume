/**
 * @vitest-environment node
 *
 * The route wrapper for the unauthenticated probe: real `checkHealth`,
 * mocked dependency factory.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HealthDeps } from "@/lib/agent-api/health";

const state = vi.hoisted(() => ({
  ok: true,
  throwOnBuild: false,
}));

vi.mock("@/lib/agent-api/deps", () => ({
  createHealthDeps: (): HealthDeps => {
    if (state.throwOnBuild) throw new Error("Missing environment variable SUPABASE_URL");
    return {
      now: () => new Date("2026-09-16T10:00:00.000Z"),
      version: "0.1.0",
      pingDb: async () => {
        if (!state.ok) throw new Error("database is paused");
      },
    };
  },
}));

const { GET } = await import("./route");

const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

beforeEach(() => {
  log.mockClear();
  state.ok = true;
  state.throwOnBuild = false;
});

interface Body {
  status: string;
  time: string;
  version?: string;
  checks: { name: string; ok: boolean; latency_ms: number; detail?: string }[];
}

describe("GET /api/health", () => {
  it("200s with the db check when Supabase answers", async () => {
    const response = await GET();
    expect(response.status).toBe(200);

    const body = (await response.json()) as Body;
    expect(body.status).toBe("ok");
    expect(body.version).toBe("0.1.0");
    expect(body.checks[0]?.name).toBe("db");
    expect(body.checks[0]?.ok).toBe(true);
    expect(typeof body.checks[0]?.latency_ms).toBe("number");
  });

  it("503s with status degraded when the db check fails", async () => {
    state.ok = false;
    const response = await GET();

    expect(response.status).toBe(503);
    const body = (await response.json()) as Body;
    expect(body.status).toBe("degraded");
    expect(body.checks[0]).toMatchObject({ name: "db", ok: false });
    expect(JSON.stringify(body)).not.toContain("database is paused");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("database is paused"));
  });

  it("still answers when the dependencies cannot be built", async () => {
    state.throwOnBuild = true;
    const response = await GET();

    expect(response.status).toBe(503);
    const body = (await response.json()) as Body;
    expect(body.status).toBe("degraded");
    expect(body.checks[0]?.ok).toBe(false);
    expect(JSON.stringify(body)).not.toContain("SUPABASE_URL");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("SUPABASE_URL"));
  });

  it("needs no credentials", async () => {
    // The handler takes no request at all — there is nothing to authenticate.
    expect(GET.length).toBe(0);
  });
});
