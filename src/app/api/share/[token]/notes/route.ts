import { NextResponse } from "next/server";

import { withRequestLog } from "@/lib/log";
import { createShareDeps } from "@/lib/share/deps";
import { handleShareNoteCreate, handleShareNotesList } from "@/lib/share/notes";

/** Node crypto (token hashing) and the service-role client: never the edge runtime. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ token: string }>;
}

/** The same three headers every share response carries (docs/00 §6). */
const GUEST_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
} as const;

/**
 * `GET /api/share/:token/notes` — the link's project's notes, newest first (docs/02 §5.1).
 * Requires `share_links.can_notes`; everything worth testing lives in `handleShareNotesList`.
 */
export const GET = withRequestLog(
  "share.notes.list",
  async (request: Request, context: Context) => {
    const { token } = await context.params;
    const outcome = await handleShareNotesList(createShareDeps(), request, token);
    return {
      response: NextResponse.json(outcome.body, {
        status: outcome.status,
        headers: { ...outcome.headers, ...GUEST_HEADERS },
      }),
      fields: outcome.log,
    };
  },
);

/**
 * `POST /api/share/:token/notes` — add a note to the link's project (docs/02 §5.1).
 * `X-Agent-Name` records the author as `agent:<name>`; without it the note is `link:<link id>`.
 */
export const POST = withRequestLog(
  "share.notes.create",
  async (request: Request, context: Context) => {
    const { token } = await context.params;
    const outcome = await handleShareNoteCreate(createShareDeps(), request, token);
    return {
      response: NextResponse.json(outcome.body, {
        status: outcome.status,
        headers: { ...outcome.headers, ...GUEST_HEADERS },
      }),
      fields: outcome.log,
    };
  },
);
