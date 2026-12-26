import { NextResponse } from "next/server";

import { cronSecret } from "@/lib/cron/secret";
import { withRequestLog } from "@/lib/log";
import { handleMailRulesCron } from "@/lib/mail/rules";
import { createServiceClient } from "@/lib/supabase/service";

/** Node crypto (the constant-time secret compare), IMAP and the service-role client. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/cron/mail-rules` (ADR-0028 D6). Every 5 minutes, from your scheduler
 * (docs/dev/cron-routes.md), with `X-Cron-Secret: $CRON_SECRET`. Runs the Correio rules
 * over new INBOX mail of every account that has one and answers counts only:
 * `{accounts, messages, tagged, read, moved, failed}`. Everything lives in `handleMailRulesCron`.
 */
export const POST = withRequestLog("cron.mail-rules", async (request: Request) => {
  let db: ReturnType<typeof createServiceClient> | undefined;
  const outcome = await handleMailRulesCron(
    {
      cronSecret: cronSecret(),
      // Built on first use, after the secret check: an unauthenticated call builds no client.
      get db() {
        return (db ??= createServiceClient());
      },
    },
    request,
  );
  return {
    response: NextResponse.json(outcome.body, { status: outcome.status }),
    fields: outcome.log,
  };
});
