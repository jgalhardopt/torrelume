/**
 * `GET /api/health` — unauthenticated liveness probe.
 *
 * Two jobs: tell an uptime monitor whether torrelume can still reach Postgres, and
 * touch the free-tier Supabase project often enough that it never pauses. The
 * database check is the cheapest query that still crosses the wire — a `head`
 * count on `agents`, PostgREST's equivalent of `select 1`.
 *
 * `checkHealth` never throws: a probe that 500s with a stack trace is worse
 * than one that reports `degraded`.
 */
import { healthResponseSchema, type HealthResponse } from "@/lib/contracts";
import { z } from "zod";

/** A check result carries how long the round trip took, which is what alerts on latency. */
export const healthCheckDetailSchema = z.object({
  name: z.string(),
  ok: z.boolean(),
  latency_ms: z.number().int().nonnegative(),
  detail: z.string().optional(),
});

/**
 * docs/02 does not define this endpoint; `healthResponseSchema` does,
 * and this extends it with the latency of each check.
 */
export const healthDetailResponseSchema = healthResponseSchema.extend({
  checks: z.array(healthCheckDetailSchema),
});
export type HealthDetailResponse = z.infer<typeof healthDetailResponseSchema>;

export interface HealthDeps {
  /** Resolves when the database answered; rejects with the reason it did not. */
  pingDb: () => Promise<void>;
  now: () => Date;
  /** `package.json` version, surfaced so a deploy can be identified from the probe. */
  version: string;
  /** Injectable clock for the latency measurement (`performance.now` in production). */
  elapsed?: () => number;
  /**
   * The sentinel's last heartbeat: age in seconds and whether that tick was ok (null =
   * never beat). Present only when `SENTINEL_HEALTH_CHECK=on` (home, once the sentinel runs);
   * absent = no `sentinel` check.
   */
  sentinelHeartbeat?: () => Promise<{ ageSeconds: number; ok: boolean } | null>;
  /** A heartbeat older than this is a failed `sentinel` check. Default 300 s (the agent host checks every 5 min). */
  sentinelMaxAgeSeconds?: number;
}

/** The agent host's watcher must see a silent sentinel within 10 minutes. */
export const SENTINEL_MAX_AGE_SECONDS = 300;

export interface HealthOutcome {
  status: number;
  body: HealthDetailResponse;
  /** Why the database check failed, for the server's log only: the probe is unauthenticated. */
  error?: string;
}

/** What an anonymous caller is told. Database errors name hosts, roles and tables. */
export const DB_DOWN_DETAIL = "the database did not answer";

/** 503 so an uptime monitor pages on a database outage, even though the app itself answered. */
export const DEGRADED_STATUS = 503;

export async function checkHealth(deps: HealthDeps): Promise<HealthOutcome> {
  const clock = deps.elapsed ?? (() => Date.now());
  const startedAt = clock();

  let failure: string | undefined;
  try {
    await deps.pingDb();
  } catch (error) {
    failure = error instanceof Error ? error.message : "unknown error";
  }
  const ok = failure === undefined;
  const latencyMs = Math.max(0, Math.round(clock() - startedAt));

  const checks: HealthDetailResponse["checks"] = [
    {
      name: "db",
      ok,
      latency_ms: latencyMs,
      ...(ok ? {} : { detail: DB_DOWN_DETAIL }),
    },
  ];

  // The sentinel's liveness, for the outside watcher on the agent host. Pass/fail only: no age,
  // no error text (the probe is unauthenticated). It does not change `status` or the HTTP code:
  // those stay "can torrelume reach Postgres", which the uptime monitor pages on.
  if (deps.sentinelHeartbeat) {
    const sentinelStarted = clock();
    let sentinelOk = false;
    try {
      // Fresh AND ok : a sentinel that beats but fails its ticks is not healthy.
      const beat = await deps.sentinelHeartbeat();
      sentinelOk =
        beat !== null &&
        beat.ok &&
        beat.ageSeconds <= (deps.sentinelMaxAgeSeconds ?? SENTINEL_MAX_AGE_SECONDS);
    } catch {
      sentinelOk = false;
    }
    checks.push({
      name: "sentinel",
      ok: sentinelOk,
      latency_ms: Math.max(0, Math.round(clock() - sentinelStarted)),
    });
  }

  const body: HealthDetailResponse = {
    status: ok ? "ok" : "degraded",
    time: deps.now().toISOString(),
    version: deps.version,
    checks,
  };

  return {
    status: ok ? 200 : DEGRADED_STATUS,
    body,
    ...(failure === undefined ? {} : { error: failure }),
  };
}

/** Narrowing helper for consumers that only care about the frozen fields. */
export function toHealthResponse(body: HealthDetailResponse): HealthResponse {
  return healthResponseSchema.parse(body);
}
