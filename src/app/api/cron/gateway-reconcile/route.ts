import { NextResponse } from "next/server";

import { cronSecret } from "@/lib/cron/secret";
import { withRequestLog } from "@/lib/log";
import { createReconcileDeps } from "@/lib/sentinel/deps";
import { handleGatewayReconcileCron } from "@/lib/sentinel/reconcile-cron";

/** Node crypto (the constant-time secret compare), the service-role client and the Bifrost client. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/cron/gateway-reconcile` (ADR-0021 D4). Every minute, from your scheduler
 * (docs/dev/cron-routes.md), with `X-Cron-Secret: $CRON_SECRET`.
 *
 * Makes the LLM gateway follow the mandates: keys of paused mandates disabled, of revoked or
 * expired ones deleted, keys without a live mandate or wider than it disabled; drift goes into the
 * reconciler heartbeat for the sentinel. Never creates or enables a key. Answers counts only;
 * nothing from a Bifrost admin response is logged or returned (they carry key plaintext).
 */
export const POST = withRequestLog("cron.gateway-reconcile", async (request: Request) => {
  const outcome = await handleGatewayReconcileCron(
    { cronSecret: cronSecret(), reconcile: () => createReconcileDeps() },
    request,
  );
  return {
    response: NextResponse.json(outcome.body, { status: outcome.status }),
    fields: outcome.log,
  };
});
