import { NextResponse } from "next/server";

import { withRequestLog } from "@/lib/log";
import { createShareDeps } from "@/lib/share/deps";
import { handleShareComplete } from "@/lib/share/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ token: string; id: string }>;
}

/**
 * `POST /api/share/:token/tasks/:id/complete` — docs/02 §5.
 * Body `{ done, note? }`; writes `guest.completed` with `actor = guest:<link id>`.
 */
export const POST = withRequestLog("share.complete", async (request: Request, context: Context) => {
  const { token, id } = await context.params;
  const outcome = await handleShareComplete(createShareDeps(), request, token, id);
  return {
    response: NextResponse.json(outcome.body, {
      status: outcome.status,
      headers: {
        ...outcome.headers,
        "x-robots-tag": "noindex, nofollow",
        "referrer-policy": "no-referrer",
        "cache-control": "no-store",
      },
    }),
    fields: outcome.log,
  };
});
