import { NextResponse } from "next/server";

import { createMonitorDeps } from "@/lib/atlas/deps";
import { handleMonitor } from "@/lib/atlas/service";
import { withRequestLog } from "@/lib/log";

/** Node crypto (HMAC, constant-time compare) and the service-role client. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/jarvis/monitor` — docs/02 §3, called by the Supabase Database
 * Webhook with `X-Torrelume-Secret`.
 *
 * Everything worth testing lives in `handleMonitor`; this handler only builds
 * the dependencies and maps the outcome onto a response. `withRequestLog`
 * times the call, writes one structured log line, and reduces any
 * unexpected throw (e.g. missing env) to the `{ error: { code, message } }`
 * envelope, so no stack trace can reach the caller.
 */
export const POST = withRequestLog("monitor", async (request: Request) => {
  const outcome = await handleMonitor(createMonitorDeps(), request);
  return {
    response: NextResponse.json(outcome.body, { status: outcome.status }),
    fields: outcome.log,
  };
});
