/**
 * Dates and times as the whole app writes them, in the instance's language and
 * time zone (`APP_LOCALE`, `APP_TIMEZONE`).
 *
 *   formatDateTime → "13 Nov 2026, 13:05"   (detail views, tooltips, tables with room)
 *   formatDate     → "13 Nov 2026"
 *   formatTime     → "13:05"
 *   formatDateShort / formatDateTimeShort  → "13 Nov" / "13 Nov, 13:05" this year,
 *                    "13 Nov 2025" for another year (dense rows; put the full form in `title`)
 *   formatRelative → "just now", "5 min ago", "3 h ago", "4 d ago", "in 2 h"
 *
 * Day first, month as a word and a 24-hour clock in every language: nobody can read it wrong.
 * The month names are a fixed table rather than ICU's `month: "short"`: pt-PT ICU writes
 * "13 de nov. de 2026", and two ICU builds (Node on the server, the phone's browser) must
 * render the same string or hydration disagrees. Only the calendar fields come from `Intl`,
 * so the zone's offset (and summer time) is still the platform's.
 *
 * Every function takes an ISO string, an epoch number or a `Date`, and returns "—" for
 * `null`, `undefined` or anything unparseable (never "Invalid Date", never "NaN").
 */
import { locale, timeZone, type Locale } from "@/i18n/config";
import { tr } from "@/i18n/format";

import { formatSpan } from "./duration";

export type DateInput = string | number | Date;

/** The em dash every formatter returns when there is no value to show. */
export const NO_VALUE = "—";

const MONTHS: Readonly<Record<Locale, readonly string[]>> = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  pt: ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"],
};

/** One formatter per zone: building an `Intl.DateTimeFormat` is slow, and lists format hundreds. */
const formatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

interface LocalParts {
  readonly year: number;
  /** 1–12. */
  readonly monthNumber: number;
  readonly month: string;
  readonly day: number;
  readonly time: string;
}

/** A valid `Date`, or `null`. */
export function toDate(value: DateInput | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function local(date: Date): LocalParts {
  const parts: Record<string, string> = {};
  for (const part of partsFormatter(timeZone()).formatToParts(date)) parts[part.type] = part.value;
  const monthNumber = Number(parts["month"]);
  return {
    year: Number(parts["year"]),
    monthNumber,
    month: MONTHS[locale()][monthNumber - 1] ?? "",
    day: Number(parts["day"]),
    time: `${parts["hour"]}:${parts["minute"]}`,
  };
}

const pad = (value: number, length = 2): string => String(value).padStart(length, "0");

/**
 * The instance's calendar day an instant falls on, as `YYYY-MM-DD`: the key to group by day or to
 * ask "is it today?". `null` for no value or an unparseable one.
 */
export function dayKey(value: DateInput | null | undefined): string | null {
  const date = toDate(value);
  if (date === null) return null;
  const p = local(date);
  return `${pad(p.year, 4)}-${pad(p.monthNumber)}-${pad(p.day)}`;
}

/** "13 Nov 2026, 13:05" */
export function formatDateTime(value: DateInput | null | undefined): string {
  const date = toDate(value);
  if (date === null) return NO_VALUE;
  const p = local(date);
  return `${p.day} ${p.month} ${p.year}, ${p.time}`;
}

/** "13 Nov 2026" */
export function formatDate(value: DateInput | null | undefined): string {
  const date = toDate(value);
  if (date === null) return NO_VALUE;
  const p = local(date);
  return `${p.day} ${p.month} ${p.year}`;
}

/** A `YYYY-MM-DD` calendar day as "13 Nov 2026", with no zone involved. */
export function formatDay(key: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  const month = match === null ? undefined : MONTHS[locale()][Number(match[2]) - 1];
  return match === null || month === undefined
    ? NO_VALUE
    : `${Number(match[3])} ${month} ${Number(match[1])}`;
}

/** "13:05" */
export function formatTime(value: DateInput | null | undefined): string {
  const date = toDate(value);
  if (date === null) return NO_VALUE;
  return local(date).time;
}

/** "13 Nov" this (local) year, "13 Nov 2025" otherwise. */
export function formatDateShort(
  value: DateInput | null | undefined,
  now: DateInput = Date.now(),
): string {
  const date = toDate(value);
  if (date === null) return NO_VALUE;
  const p = local(date);
  const nowDate = toDate(now);
  const sameYear = nowDate !== null && local(nowDate).year === p.year;
  return sameYear ? `${p.day} ${p.month}` : `${p.day} ${p.month} ${p.year}`;
}

/** "13 Nov, 13:05" this (local) year; another year drops the time: "13 Nov 2025". */
export function formatDateTimeShort(
  value: DateInput | null | undefined,
  now: DateInput = Date.now(),
): string {
  const date = toDate(value);
  if (date === null) return NO_VALUE;
  const p = local(date);
  const nowDate = toDate(now);
  const sameYear = nowDate !== null && local(nowDate).year === p.year;
  return sameYear ? `${p.day} ${p.month}, ${p.time}` : `${p.day} ${p.month} ${p.year}`;
}

/**
 * The compact stamp of dense places (a note's tooltip, a run list): "16/09/26, 10:30" in
 * Portuguese, where the all-number form is the habit and always day first. English readers disagree
 * on the order of the numbers, so there it stays "16 Sep 2026, 10:30".
 */
export function formatDateTimeCompact(value: DateInput | null | undefined): string {
  const date = toDate(value);
  if (date === null) return NO_VALUE;
  if (locale() === "en") return formatDateTime(date);
  const p = local(date);
  return `${pad(p.day)}/${pad(p.monthNumber)}/${pad(p.year % 100)}, ${p.time}`;
}

/** The instance's zone in words, for a label beside a time field: "Lisbon", "New York", "UTC". */
export function zoneLabel(): string {
  const city = (timeZone().split("/").at(-1) ?? "").replace(/_/g, " ");
  return city === "Lisbon" ? tr("Lisbon") : city;
}

/**
 * "just now" under a minute, then "5 min ago", "3 h ago", "4 d ago" (days from 48 h on, the same
 * rule as every duration); a future instant reads "in 2 h". `now` is a parameter so a
 * server render and the hydration that follows produce the same string.
 */
export function formatRelative(
  value: DateInput | null | undefined,
  now: DateInput = Date.now(),
): string {
  const date = toDate(value);
  const nowDate = toDate(now);
  if (date === null || nowDate === null) return NO_VALUE;
  const diff = date.getTime() - nowDate.getTime();
  if (Math.abs(diff) < 60_000) return tr("just now");
  const span = formatSpan(Math.abs(diff));
  return diff > 0 ? tr("in {span}", { span }) : tr("{span} ago", { span });
}
