import { NextResponse } from "next/server";

import { cronSecret } from "@/lib/cron/secret";
import { withRequestLog } from "@/lib/log";
import { createCallDeps } from "@/lib/voice/deps";
import { handleSweepCron } from "@/lib/voice/sweep";

/** Node crypto (the constant-time secret compare) and the service-role client. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/cron/atlas-calls` (docs/02 §11.4 "Sweep", ADR-0029 D4 + D6). Every minute,
 * from your scheduler
 * (docs/dev/cron-routes.md), with `X-Cron-Secret: $CRON_SECRET`.
 * Answers counts only: `{calls_swept, handoffs_lost, telegram_sent}`.
 */
export const POST = withRequestLog("cron.atlas-calls", async (request: Request) => {
  const outcome = await handleSweepCron(
    { cronSecret: cronSecret(), deps: createCallDeps },
    request,
  );
  return {
    response: NextResponse.json(outcome.body, { status: outcome.status }),
    fields: outcome.log,
  };
});
