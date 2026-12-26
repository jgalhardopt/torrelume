import { NextResponse } from "next/server";

import { createHealthDeps } from "@/lib/agent-api/deps";
import { checkHealth, DB_DOWN_DETAIL } from "@/lib/agent-api/health";
import { withRequestLog } from "@/lib/log";

/** The service-role client is Node-only; the probe must not run on the edge. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `GET /api/health` — unauthenticated. Returns `200` while Postgres
 * answers and `503` when it does not, so an uptime monitor pages on a real
 * outage. The database round trip also keeps a free Supabase project awake.
 *
 * The caller is told *that* the database did not answer; the reason goes to the log line only.
 *
 * Nothing in here may throw: a probe that 500s tells the monitor nothing. The
 * inner try/catch keeps that guarantee; `withRequestLog` only adds the
 * structured log line and stays zero-argument, same as the handler it wraps.
 */
export const GET = withRequestLog("health", async () => {
  try {
    const outcome = await checkHealth(createHealthDeps());
    return {
      response: NextResponse.json(outcome.body, { status: outcome.status }),
      ...(outcome.error === undefined ? {} : { fields: { error: outcome.error } }),
    };
  } catch (error) {
    return {
      response: NextResponse.json(
        {
          status: "degraded",
          time: new Date().toISOString(),
          checks: [
            {
              name: "db",
              ok: false,
              latency_ms: 0,
              detail: DB_DOWN_DETAIL,
            },
          ],
        },
        { status: 503 },
      ),
      fields: { error: error instanceof Error ? error.message : "unknown error" },
    };
  }
});
