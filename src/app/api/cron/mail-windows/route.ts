import { NextResponse } from "next/server";

import { cronSecret } from "@/lib/cron/secret";
import { withRequestLog } from "@/lib/log";
import { handleMailWindowsCron } from "@/lib/mail/closing-line";
import { createServiceClient } from "@/lib/supabase/service";

/** Node crypto (the constant-time secret compare) and the service-role client. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/cron/mail-windows` (ADR-0026 D6, A3). Every minute, from your scheduler
 * (docs/dev/cron-routes.md), with `X-Cron-Secret: $CRON_SECRET`. Tells the owner on Telegram
 * (Atlas's bot), once per window, what Atlas read in each mail window that ended (expired, closed,
 * or closed by "Parar tudo"): counts only. Answers `{claimed, sent, skipped, failed}`.
 */
export const POST = withRequestLog("cron.mail-windows", async (request: Request) => {
  const outcome = await handleMailWindowsCron(
    {
      cronSecret: cronSecret(),
      deps: () => ({
        db: createServiceClient(),
        telegram: {
          botToken: process.env.TELEGRAM_BOT_TOKEN,
          chatId: process.env.TELEGRAM_ADMIN_CHAT_ID,
        },
      }),
    },
    request,
  );
  return {
    response: NextResponse.json(outcome.body, { status: outcome.status }),
    fields: outcome.log,
  };
});
