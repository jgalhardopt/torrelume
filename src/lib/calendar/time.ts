/**
 * Time-zone helpers for the calendar (ADR-0023 D6). Pure, no dependencies: Node's ICU
 * (`Intl.DateTimeFormat` with `timeZone`) does the zone arithmetic, so no tz database ships here.
 *
 * Shared by the ICS builder (`ics.ts`), the mail text (`mail.ts`) and the input normalisation in
 * `service.ts`. Safe in any runtime.
 */
import { timeZone as instanceZone } from "@/i18n/config";
import { tr } from "@/i18n/calendar";

/** Wall-clock parts of an instant in a time zone. `month` is 1–12. */
export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** True when `timeZone` is an IANA name this runtime knows (`Europe/Lisbon`, `UTC`, …). */
export function isValidTimeZone(timeZone: string): boolean {
  if (timeZone.length === 0 || timeZone.length > 64) return false;
  try {
    formatterFor(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock reading of `instant` in `timeZone`. */
export function zonedParts(instant: Date, timeZone: string): ZonedParts {
  const out: Record<string, number> = {};
  for (const p of formatterFor(timeZone).formatToParts(instant)) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return {
    year: out.year!,
    month: out.month!,
    day: out.day!,
    hour: out.hour === 24 ? 0 : out.hour!,
    minute: out.minute!,
    second: out.second!,
  };
}

/** `instant`'s offset from UTC in `timeZone`, in milliseconds (Lisbon summer: +3 600 000). */
export function zoneOffsetMs(instant: Date, timeZone: string): number {
  const p = zonedParts(instant, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

const DAY_MS = 24 * 3_600_000;

/**
 * The instant a wall clock in `timeZone` shows `wall` (the wanted date and time, written as if it were
 * UTC), as every calendar reads it: a time shown twice (the clocks go back) is its first showing, and
 * a time that does not exist (they go forward) moves on by the length of the gap, never back into
 * the day before. Works for changes at midnight (Santiago, Havana) and of half an hour (Lord Howe).
 */
function wallInstant(wall: number, timeZone: string): Date {
  const before = zoneOffsetMs(new Date(wall - DAY_MS), timeZone);
  const after = zoneOffsetMs(new Date(wall + DAY_MS), timeZone);
  for (const offset of [before, after]) {
    const instant = new Date(wall - offset);
    if (zoneOffsetMs(instant, timeZone) === offset) return instant;
  }
  return new Date(wall - before);
}

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

/** `YYYY-MM-DD` of `instant`'s local date in `timeZone`. */
export function localDate(instant: Date, timeZone: string): string {
  const p = zonedParts(instant, timeZone);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** `YYYY-MM-DD` + `days` (calendar arithmetic, no zone involved). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/**
 * The first instant of `date` (`YYYY-MM-DD`) in `timeZone`: local midnight, or the first time the
 * clock shows that day where midnight is skipped.
 * `2026-07-01` in Lisbon → `2026-06-30T23:00:00.000Z`; in winter → `…T00:00:00.000Z`.
 */
export function zonedMidnight(date: string, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return wallInstant(Date.UTC(y, m - 1, d), timeZone);
}

/**
 * The instant of wall-clock `time` (`HH:MM`) on `date` (`YYYY-MM-DD`) in
 * `timeZone`. The `/calendario` form enters times in the instance's zone whatever zone the browser
 * is in, so it never hands a bare `…T10:00` to `new Date`. A time on a change day takes that time's
 * own offset, not midnight's; see `wallInstant` for a time that is shown twice or not at all.
 */
export function zonedDateTime(date: string, time: string, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const [hh, mm] = time.split(":").map(Number) as [number, number];
  return wallInstant(Date.UTC(y, m - 1, d, hh, mm), timeZone);
}

/** `HH:MM` of `instant` in `timeZone`. */
export function localTime(instant: Date, timeZone: string): string {
  const p = zonedParts(instant, timeZone);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/**
 * When an event is over. Timed: `ends_at` (exclusive). All-day: `ends_at` is local midnight of the
 * LAST day (inclusive, ADR-0023 D6), so the end is the next local midnight in the event's zone:
 * 23 or 25 hours later on a clock-change day, never a fixed 24.
 */
export function eventOverAt(event: { ends_at: string; all_day: boolean; timezone: string }): Date {
  const end = new Date(event.ends_at);
  if (!event.all_day) return end;
  const zone = event.timezone || instanceZone();
  return zonedMidnight(addDays(localDate(end, zone), 1), zone);
}

/**
 * The instance's zone as a person names it: `Europe/Lisbon` → "Lisbon", `America/New_York` →
 * "New York", `UTC` → "UTC". For the notes beside a time field.
 */
export function zoneCity(zone: string = instanceZone()): string {
  const city = (zone.split("/").at(-1) ?? zone).replaceAll("_", " ");
  // The one city name with a Portuguese form the app needs; the rest read the same.
  return city === "Lisbon" ? tr("Lisbon") : city;
}
