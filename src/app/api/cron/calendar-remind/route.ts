import { NextResponse } from "next/server";

import { handleCalendarRemindCron } from "@/lib/calendar/remind";
import { cronSecret } from "@/lib/cron/secret";
import { withRequestLog } from "@/lib/log";
import { createServiceClient } from "@/lib/supabase/service";

/** Node crypto (the constant-time secret compare) and the service-role client. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/cron/calendar-remind` (ADR-0023 D4). Every minute, from your scheduler
 * (docs/dev/cron-routes.md), with `X-Cron-Secret: $CRON_SECRET`. Sends each due
 * calendar reminder to the owner on Telegram from Atlas's bot and stamps `reminded_at` after a
 * successful send. Answers `{ due, sent, failed, expired }`. Everything worth testing lives in
 * `handleCalendarRemindCron`.
 */
export const POST = withRequestLog("cron.calendar-remind", async (request: Request) => {
  const outcome = await handleCalendarRemindCron(
    {
      cronSecret: cronSecret(),
      calendar: () => ({ db: createServiceClient() }),
      telegram: {
        botToken: process.env.TELEGRAM_BOT_TOKEN,
        chatId: process.env.TELEGRAM_ADMIN_CHAT_ID,
      },
      now: () => new Date(),
    },
    request,
  );
  return {
    response: NextResponse.json(outcome.body, { status: outcome.status }),
    fields: outcome.log,
  };
});
