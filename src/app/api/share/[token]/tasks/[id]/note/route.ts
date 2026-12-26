import { NextResponse } from "next/server";

import { withRequestLog } from "@/lib/log";
import { createShareDeps } from "@/lib/share/deps";
import { handleShareNote } from "@/lib/share/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ token: string; id: string }>;
}

/**
 * `POST /api/share/:token/tasks/:id/note` — docs/02 §5, max 2 000 chars.
 * Writes a `guest.note` event with `actor = guest:<link id>`.
 */
export const POST = withRequestLog("share.note", async (request: Request, context: Context) => {
  const { token, id } = await context.params;
  const outcome = await handleShareNote(createShareDeps(), request, token, id);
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
