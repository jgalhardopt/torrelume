import { NextResponse, type NextRequest } from "next/server";

import { loadAllMailCredentials } from "@/lib/mail/accounts";
import { mailActionError } from "@/lib/mail/action-error";
import { guardMailRoute } from "@/lib/mail/route-guard";
import { cachedUnread, countUnread } from "@/lib/mail/unread";

/**
 * docs/02 §9 addendum "Unread" — `GET /api/mail/unread`: how many messages are unread in
 * every account's INBOX, for the figure beside Correio and the Sala's "Hoje" block. Admin session
 * (cookie + OTP mark), like the other `/api/mail/*` routes. No query parameters; any given are
 * ignored. One `STATUS INBOX (UNSEEN)` per account, cached for a minute (`unread.ts`); nothing is
 * marked read.
 *
 *   200 { ok: true, total, accounts: [{ id, label, unseen }], failed: [{ id, label }], checked_at }
 *   401 no admin session · 502 the accounts could not be read (an account's IMAP failure is not a
 *   502: that account is in `failed`)
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

export async function GET(request: NextRequest): Promise<NextResponse> {
  const denied = await guardMailRoute(request);
  if (denied) return denied;

  try {
    const summary = await cachedUnread(async () => {
      const { credentials, missing } = await loadAllMailCredentials();
      return countUnread(credentials, missing, new Date());
    });
    return NextResponse.json(
      {
        ok: true,
        total: summary.total,
        accounts: summary.accounts,
        failed: summary.failed,
        checked_at: summary.checkedAt,
      },
      { headers: NO_STORE },
    );
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: mailActionError(err) },
      { status: 502, headers: NO_STORE },
    );
  }
}
