import { NextResponse } from "next/server";

import { cronSecret } from "@/lib/cron/secret";
import { withRequestLog } from "@/lib/log";
import { handleMailOutboxCron } from "@/lib/mail/outbox";
import { createServiceClient } from "@/lib/supabase/service";

/** Node crypto (the constant-time secret compare), SMTP, IMAP and the service-role client. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/cron/mail-outbox` (ADR-0028 D4). Every minute, from your scheduler
 * (docs/dev/cron-routes.md), with `X-Cron-Secret: $CRON_SECRET`. Sends the scheduled
 * messages that are due, holds the ones over 24 h late, and tells the owner on Telegram (Atlas's bot)
 * about each one that did not go. Answers counts only: `{due, sent, failed, late, stuck}`.
 * Everything lives in `handleMailOutboxCron`.
 */
export const POST = withRequestLog("cron.mail-outbox", async (request: Request) => {
  const outcome = await handleMailOutboxCron(
    {
      cronSecret: cronSecret(),
      deps: () => ({
        db: createServiceClient(),
        now: () => new Date(),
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
