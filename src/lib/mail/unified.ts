import "server-only";

/**
 * Correio — the unified inbox: INBOX of every account, merged newest first.
 *
 * Accounts are asked in parallel and fail alone: an account that times out or refuses the login
 * shows up in `errors` and the others still answer. Paging is per account: `cursors[accountId]` is
 * the `beforeUid` for that account's next page, null when it has nothing older, and an account whose
 * cursor is null is not asked again. A page may hold fewer or (by at most one per account) more than
 * `limit` messages: an account only contributes a UID-contiguous run (see below), so nothing is ever
 * skipped between pages.
 */
import { toMailError } from "./errors";
import { DEFAULT_PAGE_SIZE, listMessages } from "./imap";
import type { MailCredentials, MailPage, MessageSummary, UnifiedInbox } from "./types";

type Lister = (
  account: MailCredentials,
  mailbox: string,
  opts: { beforeUid?: number; limit?: number },
) => Promise<MailPage>;

function sortKey(m: MessageSummary): number {
  const t = Date.parse(m.receivedAt ?? m.date ?? "");
  return Number.isNaN(t) ? 0 : t;
}

/** Newest first; ties by account then UID, so the order is stable between refreshes. */
export function compareSummaries(a: MessageSummary, b: MessageSummary): number {
  return sortKey(b) - sortKey(a) || a.accountId.localeCompare(b.accountId) || b.uid - a.uid;
}

export async function unifiedInbox(
  accounts: MailCredentials[],
  opts: { limit?: number; cursors?: Record<string, number | null> } = {},
  list: Lister = listMessages,
): Promise<UnifiedInbox> {
  const limit = opts.limit ?? DEFAULT_PAGE_SIZE;
  const cursors = opts.cursors ?? {};
  const asked = accounts.filter((a) => cursors[a.id] !== null);

  const settled = await Promise.allSettled(
    asked.map((a) => {
      const before = cursors[a.id];
      return list(a, "INBOX", before ? { beforeUid: before, limit } : { limit });
    }),
  );

  const nextCursors: Record<string, number | null> = {};
  for (const a of accounts) if (cursors[a.id] === null) nextCursors[a.id] = null;

  const errors: UnifiedInbox["errors"] = [];
  const pages = new Map<string, MailPage>();
  settled.forEach((r, i) => {
    const account = asked[i]!;
    if (r.status === "fulfilled") {
      pages.set(account.id, r.value);
    } else {
      const e = toMailError(r.reason);
      errors.push({
        accountId: account.id,
        label: account.label,
        code: e.code,
        message: e.message,
      });
      // Keep where it was, so the next request retries the same page.
      nextCursors[account.id] = cursors[account.id] ?? null;
      if (cursors[account.id] === undefined) delete nextCursors[account.id];
    }
  });

  const cut = new Set(
    [...pages.values()]
      .flatMap((p) => p.messages)
      .sort(compareSummaries)
      .slice(0, limit),
  );

  // The cut is by date but the cursors are by UID, and the two orders can disagree (a message moved
  // back into INBOX gets a new, high UID and keeps its old date). So each account contributes only
  // the longest UID-descending prefix of its page that made the cut; its cursor sits just above the
  // first message left out, and nothing below a cursor is ever skipped.
  //
  // That prefix is never empty: an account whose newest UID missed the cut still shows that one
  // message (at its place by date). Otherwise the account would get no cursor at all, so the panel
  // would offer no "Carregar mais" for it once the others are done, and when every account missed,
  // each request would return nothing and the next the very same nothing.
  const kept: MessageSummary[] = [];
  for (const [accountId, page] of pages) {
    const byUid = [...page.messages].sort((a, b) => b.uid - a.uid);
    let k = byUid.length > 0 ? 1 : 0;
    while (k < byUid.length && cut.has(byUid[k]!)) k++;
    kept.push(...byUid.slice(0, k));
    nextCursors[accountId] = k === byUid.length ? page.nextBeforeUid : byUid[k - 1]!.uid;
  }
  const messages = kept.sort(compareSummaries);

  return { messages, cursors: nextCursors, errors };
}
