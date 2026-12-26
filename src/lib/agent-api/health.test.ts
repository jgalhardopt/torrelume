/**
 * @vitest-environment node
 *
 * The health probe. It must answer whatever the database does, and it
 * must never throw: an uptime monitor reads the status code, not a stack trace.
 */
import { describe, expect, it } from "vitest";

import { healthResponseSchema } from "@/lib/contracts";

import {
  checkHealth,
  DB_DOWN_DETAIL,
  healthDetailResponseSchema,
  toHealthResponse,
  type HealthDeps,
} from "./health";

const NOW = new Date("2026-09-16T10:00:00.000Z");

function deps(overrides: Partial<HealthDeps> = {}): HealthDeps {
  let ticks = 0;
  return {
    now: () => NOW,
    version: "0.1.0",
    // Two reads: start and end, 12 ms apart.
    elapsed: () => (ticks++ === 0 ? 1_000 : 1_012),
    pingDb: async () => {},
    ...overrides,
  };
}

describe("checkHealth", () => {
  it("reports ok with the database latency", async () => {
    const outcome = await checkHealth(deps());

    expect(outcome.status).toBe(200);
    expect(outcome.body).toEqual({
      status: "ok",
      time: NOW.toISOString(),
      version: "0.1.0",
      checks: [{ name: "db", ok: true, latency_ms: 12 }],
    });
    expect(() => healthDetailResponseSchema.parse(outcome.body)).not.toThrow();
  });

  it("reports degraded with 503 when the database fails", async () => {
    const outcome = await checkHealth(
      deps({
        pingDb: async () => {
          throw new Error("connection refused");
        },
      }),
    );

    expect(outcome.status).toBe(503);
    expect(outcome.body.status).toBe("degraded");
    expect(outcome.body.checks[0]).toEqual({
      name: "db",
      ok: false,
      latency_ms: 12,
      // The reason is for the server's log, not for an anonymous caller.
      detail: DB_DOWN_DETAIL,
    });
    expect(outcome.error).toBe("connection refused");
  });

  it("never throws, whatever the ping rejects with", async () => {
    const outcome = await checkHealth(
      deps({
        pingDb: () => Promise.reject("boom"),
      }),
    );

    expect(outcome.status).toBe(503);
    expect(outcome.body.checks[0]?.detail).toBe(DB_DOWN_DETAIL);
    expect(outcome.error).toBe("unknown error");
  });

  it("still satisfies the frozen health contract", async () => {
    const outcome = await checkHealth(deps());
    expect(() => healthResponseSchema.parse(toHealthResponse(outcome.body))).not.toThrow();
  });
});

/* The sentinel's liveness, for the outside watcher on the agent host. */
describe("checkHealth: sentinel check", () => {
  const ticking = () => {
    let t = 0;
    return () => (t += 3);
  };
  const beat =
    (ageSeconds: number, ok = true) =>
    async () => ({ ageSeconds, ok });

  it("is absent unless the deployment turns it on", async () => {
    const outcome = await checkHealth(deps());
    expect(outcome.body.checks.map((c) => c.name)).toEqual(["db"]);
  });

  it("passes only on a fresh heartbeat whose tick was ok, without detail", async () => {
    const fresh = await checkHealth(deps({ elapsed: ticking(), sentinelHeartbeat: beat(60) }));
    expect(fresh.body.checks[1]).toEqual({ name: "sentinel", ok: true, latency_ms: 3 });

    const stale = await checkHealth(deps({ elapsed: ticking(), sentinelHeartbeat: beat(301) }));
    expect(stale.body.checks[1]).toEqual({ name: "sentinel", ok: false, latency_ms: 3 });

    const failing = await checkHealth(
      deps({ elapsed: ticking(), sentinelHeartbeat: beat(30, false) }),
    );
    expect(failing.body.checks[1]?.ok).toBe(false);

    const never = await checkHealth(
      deps({ elapsed: ticking(), sentinelHeartbeat: async () => null }),
    );
    expect(never.body.checks[1]?.ok).toBe(false);

    const broken = await checkHealth(
      deps({
        elapsed: ticking(),
        sentinelHeartbeat: () => Promise.reject(new Error("permission denied for table x")),
      }),
    );
    expect(broken.body.checks[1]).toEqual({ name: "sentinel", ok: false, latency_ms: 3 });
    expect(JSON.stringify(broken.body)).not.toContain("permission denied");
  });

  it("does not change the status or the HTTP code (those stay the database's)", async () => {
    const outcome = await checkHealth(deps({ sentinelHeartbeat: beat(9_999, false) }));
    expect(outcome.status).toBe(200);
    expect(outcome.body.status).toBe("ok");
    expect(() => healthDetailResponseSchema.parse(outcome.body)).not.toThrow();
  });

  it("honours a configured maximum age", async () => {
    const outcome = await checkHealth(
      deps({ sentinelHeartbeat: beat(400), sentinelMaxAgeSeconds: 600 }),
    );
    expect(outcome.body.checks[1]?.ok).toBe(true);
  });
});
