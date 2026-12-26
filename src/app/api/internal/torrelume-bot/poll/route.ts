import { NextResponse } from "next/server";

import { cronSecret } from "@/lib/cron/secret";
import { torrelumeBotConfig } from "@/lib/torrelume-bot/mail";
import { handleTorrelumeBotPoll } from "@/lib/torrelume-bot/poll";
import { log } from "@/lib/log";
import { createServiceClient } from "@/lib/supabase/service";

/** Node crypto (the constant-time secret compare, the nonces) and the service-role client. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** One long poll (25 s) plus the taps it returns. */
export const maxDuration = 60;

/**
 * `POST /api/internal/torrelume-bot/poll` (ADR-0026 D10, A6). Called in a loop by the
 * `torrelume-bot-poller` service on the server, with `X-Cron-Secret: $CRON_SECRET`. Each call is one
 * `getUpdates` long poll of torrelume's own bot (outbound, no webhook), the taps it returns, and the
 * edit of every request message whose request ended. Answers counts only, or `{notConfigured: true}`
 * without `TORRELUME_BOT_TOKEN` / `TELEGRAM_ADMIN_CHAT_ID`.
 *
 * Not wrapped in `withRequestLog`: the poller calls it ~3 000 times a day, so a line is written
 * only when something happened (an update, an edit, a failure).
 */
export async function POST(request: Request): Promise<NextResponse> {
  const outcome = await handleTorrelumeBotPoll(
    {
      cronSecret: cronSecret(),
      runtime: () => {
        const config = torrelumeBotConfig();
        return config === null ? null : { db: createServiceClient(), config };
      },
    },
    request,
  );
  const quiet =
    outcome.status === 200 &&
    !outcome.log.updates &&
    !outcome.log.settled &&
    !outcome.log.telegramFailed &&
    !outcome.log.stalled;
  if (!quiet) log(outcome.status === 200 ? "info" : "warn", outcome.log.route, outcome.log);
  return NextResponse.json(outcome.body, { status: outcome.status });
}
