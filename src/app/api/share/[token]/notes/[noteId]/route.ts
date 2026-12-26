import { NextResponse } from "next/server";

import { withRequestLog } from "@/lib/log";
import { createShareDeps } from "@/lib/share/deps";
import { handleShareNoteDelete, handleShareNoteUpdate } from "@/lib/share/notes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ token: string; noteId: string }>;
}

const GUEST_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
} as const;

/**
 * `PATCH /api/share/:token/notes/:noteId` — correct a note (docs/02 §5.1).
 *
 * Only a note created through **this** link, and only while the link is still valid: a revoked or
 * expired link 410s before the note is even loaded, which is what makes "for a time frame such as
 * 3 hours" a real boundary rather than a convention.
 */
export const PATCH = withRequestLog(
  "share.notes.update",
  async (request: Request, context: Context) => {
    const { token, noteId } = await context.params;
    const outcome = await handleShareNoteUpdate(createShareDeps(), request, token, noteId);
    return {
      response: NextResponse.json(outcome.body, {
        status: outcome.status,
        headers: { ...outcome.headers, ...GUEST_HEADERS },
      }),
      fields: outcome.log,
    };
  },
);

/** `DELETE /api/share/:token/notes/:noteId` — same ownership rule as `PATCH`. */
export const DELETE = withRequestLog(
  "share.notes.delete",
  async (request: Request, context: Context) => {
    const { token, noteId } = await context.params;
    const outcome = await handleShareNoteDelete(createShareDeps(), request, token, noteId);
    return {
      response: NextResponse.json(outcome.body, {
        status: outcome.status,
        headers: { ...outcome.headers, ...GUEST_HEADERS },
      }),
      fields: outcome.log,
    };
  },
);
