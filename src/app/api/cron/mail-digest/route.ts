import { NextResponse } from "next/server";

import { cronSecret } from "@/lib/cron/secret";
import { withRequestLog } from "@/lib/log";
import { loadMailCredentials } from "@/lib/mail/accounts";
import { createSupabaseDigestStore, handleMailDigestCron } from "@/lib/mail/digest-run";
import { searchMessages } from "@/lib/mail/imap";
import { createServiceClient } from "@/lib/supabase/service";

/** Node crypto (the constant-time secret compare), Vault, IMAP and the service-role client. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/cron/mail-digest` (ADR-0026 D3, A4). Every 5 minutes, from the systemd
 * timer `torrelume-mail-digest.timer` on the server, with `X-Cron-Secret: $CRON_SECRET`. When one of the
 * times the owner set in Definições → Correio → Resumo agendado is due, opens a headers window for this
 * run only, lists the new mail's headers, records each read, closes the window and keeps the
 * digest for Atlas's briefing. Answers counts only: `{due, ran, refused, accounts, messages,
 * failed}`. Everything lives in `handleMailDigestCron`; the header search is the only IMAP call
 * handed in (no body reader exists for a digest).
 */
export const POST = withRequestLog("cron.mail-digest", async (request: Request) => {
  const outcome = await handleMailDigestCron(
    {
      cronSecret: cronSecret(),
      deps: () => ({
        store: createSupabaseDigestStore(createServiceClient()),
        now: () => new Date(),
        credentials: loadMailCredentials,
        searchHeaders: searchMessages,
      }),
    },
    request,
  );
  return {
    response: NextResponse.json(outcome.body, { status: outcome.status }),
    fields: outcome.log,
  };
});
