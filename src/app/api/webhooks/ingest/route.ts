import { NextResponse } from "next/server";

import { createIngestDeps } from "@/lib/ingest/deps";
import { handleIngest } from "@/lib/ingest/service";
import { withRequestLog } from "@/lib/log";

/** Node crypto (key hashing) and the service-role client: never the edge runtime. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/webhooks/ingest` — docs/02 §2, scope `ingest`.
 *
 * Everything worth testing lives in `handleIngest`; this handler only builds the
 * dependencies and maps the outcome onto a response. `withRequestLog`
 * times the call, writes one structured log line, and reduces any unexpected
 * throw (e.g. missing env) to the `{ error: { code, message } }` envelope, so no
 * stack trace can reach the caller.
 */
export const POST = withRequestLog("ingest", async (request: Request) => {
  const outcome = await handleIngest(createIngestDeps(), request);
  return {
    response: NextResponse.json(outcome.body, {
      status: outcome.status,
      headers: outcome.headers,
    }),
    fields: outcome.log,
  };
});
