import "server-only";

/**
 * How many messages wait unread in the INBOX of every mail
 * account, for the figure beside Correio in the bar and the Sala's "Hoje" block.
 *
 * One `STATUS INBOX (UNSEEN)` per account: no message is fetched, selected or flagged, so the count
 * never marks anything read. Accounts are read in parallel; one that fails (or has no password) is
 * left out of the total and listed in `failed`, never fails the rest.
 *
 * The answer is kept for `UNREAD_TTL_MS` in this process: the bar asks every couple of minutes from
 * every open tab, and the IMAP servers should not see a login per tab per poll. Reading, marking or
 * moving a message in the Correio drops the cached answer (`forgetUnread`), so the figure follows
 * at the next poll. Concurrent callers during a count share the same count.
 */
import { DEMO_MODE } from "../demo/flag";
import { withImap } from "./imap";
import type { MailAccount, MailCredentials } from "./types";

/** How long one count is served from memory. */
export const UNREAD_TTL_MS = 60_000;
/** One account's STATUS, connection included; a slow server is left out rather than waited on. */
export const UNREAD_TIMEOUT_MS = 8_000;

export interface UnreadAccount {
  readonly id: string;
  readonly label: string;
  readonly unseen: number;
}

export interface UnreadSummary {
  /** Unread messages across the accounts that answered. */
  readonly total: number;
  readonly accounts: readonly UnreadAccount[];
  /** Accounts that could not be counted: no password stored, or the server did not answer. */
  readonly failed: readonly { readonly id: string; readonly label: string }[];
  readonly checkedAt: string;
}

export type UnseenCounter = (account: MailCredentials) => Promise<number>;

/** `STATUS INBOX (UNSEEN)` on one account. */
export const inboxUnseen: UnseenCounter = (account) =>
  withImap(
    account,
    async (client) => {
      const status = await client.status("INBOX", { unseen: true });
      // imapflow answers `false` when the server refused the STATUS: that account failed.
      if (status === false || typeof status.unseen !== "number") {
        throw new Error("STATUS INBOX gave no UNSEEN");
      }
      return status.unseen;
    },
    { timeoutMs: UNREAD_TIMEOUT_MS },
  );

/** Counts every account with a password; the others go straight to `failed`. */
export async function countUnread(
  credentials: readonly MailCredentials[],
  missing: readonly MailAccount[],
  now: Date,
  count: UnseenCounter = inboxUnseen,
): Promise<UnreadSummary> {
  const settled = await Promise.allSettled(credentials.map((account) => count(account)));
  const accounts: UnreadAccount[] = [];
  const failed: { id: string; label: string }[] = missing.map((a) => ({
    id: a.id,
    label: a.label,
  }));
  settled.forEach((result, i) => {
    const account = credentials[i]!;
    if (result.status === "fulfilled" && Number.isFinite(result.value) && result.value >= 0) {
      accounts.push({ id: account.id, label: account.label, unseen: Math.trunc(result.value) });
    } else {
      failed.push({ id: account.id, label: account.label });
    }
  });
  return {
    total: accounts.reduce((sum, a) => sum + a.unseen, 0),
    accounts,
    failed,
    checkedAt: now.toISOString(),
  };
}

let cached: { readonly at: number; readonly value: UnreadSummary } | null = null;
let inflight: Promise<UnreadSummary> | null = null;
/** Bumped by `forgetUnread`: a count that started before it is not kept. */
let generation = 0;

/** The cached count while it is fresh, else a new one (shared by concurrent callers). */
export async function cachedUnread(
  load: () => Promise<UnreadSummary>,
  nowMs: number = Date.now(),
): Promise<UnreadSummary> {
  // Each visitor of the demo has their own mailbox: one shared count would be somebody else's.
  if (DEMO_MODE) return load();
  if (cached !== null && nowMs - cached.at < UNREAD_TTL_MS) return cached.value;
  if (inflight !== null) return inflight;
  const started = generation;
  inflight = (async () => {
    try {
      const value = await load();
      if (started === generation) cached = { at: nowMs, value };
      return value;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Drops the cached count (a message was read, marked or moved). */
export function forgetUnread(): void {
  generation += 1;
  cached = null;
}
