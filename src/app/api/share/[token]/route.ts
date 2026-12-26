import { NextResponse } from "next/server";

import { withRequestLog } from "@/lib/log";
import { createShareDeps } from "@/lib/share/deps";
import { handleShareView } from "@/lib/share/service";

/** Node crypto (token hashing) and the service-role client: never the edge runtime. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ token: string }>;
}

/**
 * `GET /api/share/:token` — the JSON form of the guest view the `/share/:token`
 * page renders server-side (docs/02 §5). The client component on that page uses
 * it to refresh after a completion; everything worth testing lives in
 * `handleShareView`.
 *
 * `noindex` / `no-referrer` are set here too (docs/00 §6), because a JSON
 * response never goes through the page's `metadata` export.
 */
export const GET = withRequestLog("share.view", async (request: Request, context: Context) => {
  const { token } = await context.params;
  const outcome = await handleShareView(createShareDeps(), request, token);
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
