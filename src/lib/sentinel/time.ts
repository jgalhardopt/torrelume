/**
 * The clocks the sentinel reasons in.
 *
 * API budgets reset on the UTC day and month (like Bifrost's calendar-aligned
 * budgets and `mandate_spend` in the database, migration 087), so the spend rules use UTC keys.
 * What is not a budget stays on the owner's day, the instance's time zone (`APP_TIMEZONE`): the alert
 * cap of 6 messages a day, the out-of-mandate daily count, the once-a-day dedupes and the morning
 * briefing. Runaway windows are plain UTC buckets: an hour is an hour wherever it is counted.
 */
import { timeZone } from "@/i18n/config";

const formats = new Map<string, Intl.DateTimeFormat>();

function dayFormat(zone: string): Intl.DateTimeFormat {
  let format = formats.get(zone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    formats.set(zone, format);
  }
  return format;
}

/** `YYYY-MM-DD` of `now` on the owner's calendar. */
export function localDayKey(now: Date, zone: string = timeZone()): string {
  return dayFormat(zone).format(now);
}

const MINUTE_MS = 60_000;
/** Longer than any local day (25 h where summer time ends). */
const DAY_SEARCH_MINUTES = 27 * 60;

/**
 * The instant the owner's current day began. Found by looking for the first minute with today's date,
 * so it holds on 23 h and 25 h days, where the clocks change at midnight, and for a zone name the
 * database would not know: the queries get an instant, never a name.
 */
export function localDayStart(now: Date, zone: string = timeZone()): Date {
  const today = localDayKey(now, zone);
  const end = Math.floor(now.getTime() / MINUTE_MS);
  let before = end - DAY_SEARCH_MINUTES;
  let from = end;
  while (from - before > 1) {
    const middle = Math.floor((before + from) / 2);
    if (localDayKey(new Date(middle * MINUTE_MS), zone) === today) from = middle;
    else before = middle;
  }
  return new Date(from * MINUTE_MS);
}

/** `YYYY-MM-DDTHH` in UTC. */
export function utcHourKey(now: Date): string {
  return now.toISOString().slice(0, 13);
}

/** `YYYY-MM-DDTHH:MM` in UTC. */
export function utcMinuteKey(now: Date): string {
  return now.toISOString().slice(0, 16);
}

/** The UTC bucket of `minutes` minutes that `now` falls into, as `YYYY-MM-DDTHH:MM` of its start. */
export function utcBucketKey(now: Date, minutes: number): string {
  const size = Math.max(1, Math.floor(minutes)) * 60_000;
  return utcMinuteKey(new Date(Math.floor(now.getTime() / size) * size));
}

/** Milliseconds from `iso` to `now`; `Infinity` for a missing or unparseable time. */
export function ageMs(now: Date, iso: string | null | undefined): number {
  if (!iso) return Number.POSITIVE_INFINITY;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? now.getTime() - at : Number.POSITIVE_INFINITY;
}
