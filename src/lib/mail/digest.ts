/**
 * ADR-0026 D3, amendment A4 — the scheduled digest, pure part: when a run is due, what
 * window of mail it covers, and what the digest holds.
 *
 * **What a digest holds** (sender and subject only, no excerpts): per account,
 * how many messages arrived in the window and how many are unread; the senders who wrote most (per
 * account, so the briefing can leave out an account the owner has since closed to Atlas); the
 * newest few as account, sender, subject and date. Each item is built from a whitelist of
 * `MessageSummary` fields, so nothing else a summary may carry (`to`, flags, UID, size, a
 * `snippet`) can reach the digest, whatever the reader or the settings hand in. No field may be
 * named like a body (`text`, `snippet`, …): the database refuses such a digest too (migration 116).
 *
 * **When** (the instance's clock): a slot is one of the owner's times on one of his weekdays. A run
 * is due for the latest slot not older than `DIGEST_GRACE_MINUTES` (the timer fires every 5
 * minutes; 30 covers a missed tick or an app restart). Each slot runs at most once: the database
 * keys runs by slot (`mail_digests.slot_at` unique).
 *
 * **Which mail**: received since the slot of the last digest that worked (at most 7 days back), up to
 * the run, so a run that was missed or failed leaves its mail to the next one. Before the first
 * digest: since the previous slot of the schedule, or 24 hours when it has only this one. IMAP `SINCE` is by day, so the reader
 * asks for the day and this module keeps what arrived after the instant.
 */
import { z } from "zod";

import { timeZone } from "@/i18n/config";
import { addDays, localDate, zonedDateTime } from "@/lib/calendar/time";

import type { MailDigestSettings } from "./digest-settings";
import type { MessageSummary } from "./types";

/** A slot is still due this long after its time (≥ the 5-minute timer, with room for a restart). */
export const DIGEST_GRACE_MINUTES = 30;
/** D5: one listing is at most 50 messages, the cap of a `mail_grant_uses` row. */
export const DIGEST_LIST_LIMIT = 50;
/** The newest messages listed by sender and subject, all accounts together. */
export const DIGEST_MESSAGES_MAX = 15;
export const DIGEST_SENDERS_MAX = 5;
/** Senders kept per account, so the top 5 can be recomputed when an account is closed to Atlas. */
export const DIGEST_ACCOUNT_SENDERS_MAX = 10;
export const DIGEST_SUBJECT_MAX = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

/* -------------------------------------------------------------------------- */
/* Schedule                                                                   */
/* -------------------------------------------------------------------------- */

/** ISO weekday (1 = Monday … 7 = Sunday) of a `YYYY-MM-DD` date. */
function isoWeekday(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return day === 0 ? 7 : day;
}

function slotsOn(settings: MailDigestSettings, date: string): Date[] {
  if (!settings.weekdays.includes(isoWeekday(date))) return [];
  return settings.times.map((time) => zonedDateTime(date, time, timeZone()));
}

const latest = (dates: readonly Date[]): Date | null =>
  dates.reduce<Date | null>((best, d) => (best === null || d > best ? d : best), null);

/** The slot a run at `now` is for, or null (switched off, no account, nothing due). */
export function dueSlot(
  settings: MailDigestSettings,
  now: Date,
  graceMinutes = DIGEST_GRACE_MINUTES,
): Date | null {
  if (!settings.enabled || settings.account_ids.length === 0) return null;
  const today = localDate(now, timeZone());
  // Yesterday too: a 23:50 slot is still due at 00:05.
  const candidates = [...slotsOn(settings, addDays(today, -1)), ...slotsOn(settings, today)].filter(
    (slot) =>
      slot.getTime() <= now.getTime() && now.getTime() - slot.getTime() < graceMinutes * 60_000,
  );
  return latest(candidates);
}

/** The schedule's slot before `slot`, within the 7 days before it; null when there is none. */
export function previousSlot(settings: MailDigestSettings, slot: Date): Date | null {
  const day = localDate(slot, timeZone());
  for (let back = 0; back <= 7; back += 1) {
    const found = latest(slotsOn(settings, addDays(day, -back)).filter((s) => s < slot));
    if (found) return found;
  }
  return null;
}

/**
 * Where the run's window starts: the slot of the last digest that worked (`lastDone`), else the
 * schedule's previous slot, else 24 h before; never more than 7 days back.
 */
export function digestWindowFrom(
  settings: MailDigestSettings,
  slot: Date,
  lastDone: Date | null = null,
): Date {
  const done = lastDone !== null && lastDone < slot ? lastDone : null;
  const previous = done ?? previousSlot(settings, slot);
  const floor = slot.getTime() - 7 * DAY_MS;
  const from = previous ? previous.getTime() : slot.getTime() - DAY_MS;
  return new Date(Math.max(from, floor));
}

/* -------------------------------------------------------------------------- */
/* The digest                                                                 */
/* -------------------------------------------------------------------------- */

export const digestAccountSchema = z.strictObject({
  account_id: z.string(),
  label: z.string(),
  /** Messages that arrived in the window (of the newest 50 per folder). */
  count: z.number().int().nonnegative(),
  unseen: z.number().int().nonnegative(),
  /** A folder had 50 or more in the window: `count` is a floor. */
  more: z.boolean(),
  /** The account (or one of its folders) could not be read or recorded. */
  failed: z.boolean(),
});

export const digestSenderSchema = z.strictObject({
  sender: z.string(),
  count: z.number().int().positive(),
});

/**
 * Stored per account (top 10 each): the briefing merges them over the accounts still open to Atlas
 * (`topSenders`), so a sender seen only in an account the owner has since closed is never served.
 */
export const digestAccountSenderSchema = z.strictObject({
  account_id: z.string(),
  /** Lower-case address (or name when there is none): merges one sender across accounts. */
  key: z.string(),
  sender: z.string(),
  count: z.number().int().positive(),
});

/** D3: account, sender, subject, date. Nothing else. */
export const digestMessageSchema = z.strictObject({
  account_id: z.string(),
  account_label: z.string(),
  from_name: z.string(),
  from_address: z.string(),
  subject: z.string(),
  date: z.string().nullable(),
});

export const mailDigestSchema = z.strictObject({
  slot_at: z.string(),
  window_from: z.string(),
  generated_at: z.string(),
  total: z.number().int().nonnegative(),
  unseen: z.number().int().nonnegative(),
  accounts: z.array(digestAccountSchema).max(10),
  account_senders: z.array(digestAccountSenderSchema).max(10 * DIGEST_ACCOUNT_SENDERS_MAX),
  messages: z.array(digestMessageSchema).max(DIGEST_MESSAGES_MAX),
});

export type MailDigest = z.infer<typeof mailDigestSchema>;
export type DigestAccount = z.infer<typeof digestAccountSchema>;
export type DigestAccountSender = z.infer<typeof digestAccountSenderSchema>;
export type DigestSender = z.infer<typeof digestSenderSchema>;

/** The top senders over the given per-account entries, merged by sender, at most 5. */
export function topSenders(entries: readonly DigestAccountSender[]): DigestSender[] {
  const merged = new Map<string, DigestSender>();
  for (const e of entries) {
    const bucket = merged.get(e.key);
    if (bucket) bucket.count += e.count;
    else merged.set(e.key, { sender: e.sender, count: e.count });
  }
  return [...merged.values()]
    .sort((a, b) => b.count - a.count || a.sender.localeCompare(b.sender))
    .slice(0, DIGEST_SENDERS_MAX);
}

export interface DigestFolderRead {
  folder: string;
  /** Newest first, at most `DIGEST_LIST_LIMIT`. */
  messages: readonly MessageSummary[];
  /** How many matched the day search (may exceed `messages.length`). */
  matched: number;
}

export interface DigestAccountRead {
  accountId: string;
  label: string;
  /** The folders read and recorded; a folder that failed is left out and sets `failed`. */
  folders: readonly DigestFolderRead[];
  failed: boolean;
}

/** Control characters out, length capped: header text is the sender's, not ours. */
function clean(value: string, max: number): string {
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .trim()
    .slice(0, max);
}

/** When the message arrived: the server's date, else the Date header; null when neither. */
function arrivedAt(m: MessageSummary): number | null {
  const iso = m.receivedAt ?? m.date;
  if (iso === null) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/** In the window: arrived at or after `from`. A message with no date at all is kept. */
export function inWindow(
  messages: readonly MessageSummary[],
  from: Date,
): readonly MessageSummary[] {
  return messages.filter((m) => {
    const at = arrivedAt(m);
    return at === null || at >= from.getTime();
  });
}

/** The one place a message becomes a digest item: four whitelisted fields and the account. */
function digestItem(m: MessageSummary, label: string): z.infer<typeof digestMessageSchema> {
  const sender = m.from[0] ?? { name: "", address: "" };
  return {
    account_id: m.accountId,
    account_label: clean(label, 100),
    from_name: clean(sender.name, 200),
    from_address: clean(sender.address, 320),
    subject: clean(m.subject, DIGEST_SUBJECT_MAX),
    date: m.receivedAt ?? m.date,
  };
}

export function buildDigest(input: {
  slotAt: Date;
  windowFrom: Date;
  now: Date;
  accounts: readonly DigestAccountRead[];
}): MailDigest {
  const accounts: DigestAccount[] = [];
  const items: { at: number; item: z.infer<typeof digestMessageSchema> }[] = [];
  const accountSenders: DigestAccountSender[] = [];

  for (const account of input.accounts) {
    const senders = new Map<string, DigestAccountSender>();
    let count = 0;
    let unseen = 0;
    let more = false;
    for (const folder of account.folders) {
      const kept = inWindow(folder.messages, input.windowFrom);
      count += kept.length;
      unseen += kept.filter((m) => !m.seen).length;
      if (kept.length === folder.messages.length && folder.matched > folder.messages.length) {
        more = true;
      }
      for (const m of kept) {
        const item = digestItem(m, account.label);
        items.push({ at: arrivedAt(m) ?? 0, item });
        const key = (item.from_address || item.from_name).toLowerCase();
        if (!key) continue;
        const label = item.from_name ? item.from_name : item.from_address;
        const bucket = senders.get(key);
        if (bucket) bucket.count += 1;
        else senders.set(key, { account_id: account.accountId, key, sender: label, count: 1 });
      }
    }
    accountSenders.push(
      ...[...senders.values()]
        .sort((a, b) => b.count - a.count || a.sender.localeCompare(b.sender))
        .slice(0, DIGEST_ACCOUNT_SENDERS_MAX),
    );
    accounts.push({
      account_id: account.accountId,
      label: clean(account.label, 100),
      count,
      unseen,
      more,
      failed: account.failed,
    });
  }

  const total = accounts.reduce((sum, a) => sum + a.count, 0);
  return {
    slot_at: input.slotAt.toISOString(),
    window_from: input.windowFrom.toISOString(),
    generated_at: input.now.toISOString(),
    total,
    unseen: accounts.reduce((sum, a) => sum + a.unseen, 0),
    accounts,
    account_senders: accountSenders,
    messages: items
      .sort((a, b) => b.at - a.at)
      .slice(0, DIGEST_MESSAGES_MAX)
      .map((x) => x.item),
  };
}
