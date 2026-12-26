import { NextResponse } from "next/server";

import { createArchiveDeps } from "@/lib/archive/deps";
import { handleArchiveCron } from "@/lib/archive/service";
import { withRequestLog } from "@/lib/log";

/** Node crypto (the constant-time secret compare) and the service-role client. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/cron/archive` (ADR-0008 §5). Called nightly at 03:30 UTC by the n8n
 * workflow in `integrations/n8n/torrelume-archive-purge.workflow.json` with `X-Cron-Secret: $CRON_SECRET`,
 * and by the owner's "purgar agora" for whoever does not want to wait for it.
 *
 * No body. It marks finished work as archived (`archive_done_tasks`, 7 days) and drains
 * `archive_purge_queue`, answering `{ archived, purged, failed }`.
 *
 * Everything worth testing lives in `handleArchiveCron`; this handler only builds the
 * dependencies and maps the outcome onto a response. `withRequestLog` times the call, writes
 * one structured line and reduces an unexpected throw (e.g. a missing service-role key) to the
 * standard error envelope, so no stack trace can reach the caller.
 */
export const POST = withRequestLog("cron.archive", async (request: Request) => {
  const outcome = await handleArchiveCron(createArchiveDeps(), request);
  return {
    response: NextResponse.json(outcome.body, { status: outcome.status }),
    fields: outcome.log,
  };
});
