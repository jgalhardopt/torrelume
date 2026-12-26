/**
 * ITIP (RFC 5546) invitation builder: one VCALENDAR with one VEVENT, METHOD REQUEST or
 * CANCEL (ADR-0023 D1, D6). Pure and dependency-free: same input, same bytes, so the tests are
 * golden strings.
 *
 * - CRLF line endings; content lines folded at 75 octets (RFC 5545 §3.1). A fold never splits a
 *   UTF-8 sequence: lines are cut between code points, counted in bytes.
 * - TEXT values escaped (`\\`, `\;`, `\,`, newline → `\n`) (§3.3.11).
 * - Timed events in Europe/Lisbon: `TZID=Europe/Lisbon` + the VTIMEZONE below (an instant in the
 *   second pass of October's repeated hour: UTC). Any other zone: UTC (`…Z`), no VTIMEZONE: this
 *   builder never emits a TZID it cannot describe.
 * - All-day: `VALUE=DATE`; `endsAt` is the LAST day (inclusive, docs/01 §9.16) and DTEND the day
 *   after it (exclusive, as RFC 5545 wants). Dates are read in the event's zone, not UTC.
 * - CANCEL: `STATUS:CANCELLED`, the sequence as given (the caller bumps it), no VALARM.
 * - VALARM (DISPLAY) only on REQUEST with `remindMinutesBefore`; Gmail ignores it (D4), other
 *   calendars use it.
 */
import { icsProdid } from "./identity";
import { addDays, localDate, zonedParts } from "./time";

export type ItipMethod = "REQUEST" | "CANCEL";

export interface InviteParty {
  email: string;
  name?: string | null;
}

export interface BuildInviteInput {
  method: ItipMethod;
  uid: string;
  sequence: number;
  title: string;
  descriptionText?: string | null;
  /** Link back to torrelume (task, project or /calendario). Also appended to DESCRIPTION. */
  url?: string | null;
  location?: string | null;
  startsAt: Date | string;
  endsAt: Date | string;
  allDay: boolean;
  /** IANA zone. Only `Europe/Lisbon` gets TZID + VTIMEZONE; others are written in UTC. */
  timezone: string;
  organizer: InviteParty;
  attendee: InviteParty;
  /** DTSTAMP: when this message was made. */
  dtstamp: Date | string;
  remindMinutesBefore?: number | null;
}

export const LISBON_TZID = "Europe/Lisbon";

/**
 * Europe/Lisbon since 1996 (EU rule): WEST (+01:00) from the last Sunday of March 01:00 UTC
 * (01:00 local WET → 02:00) to the last Sunday of October 01:00 UTC (02:00 local WEST → 01:00).
 * DTSTART is the local time of the change in the offset it changes FROM; 1970-03-29 and
 * 1970-10-25 are those Sundays, the conventional anchors (same block as the tz database exports).
 */
export const LISBON_VTIMEZONE: readonly string[] = [
  "BEGIN:VTIMEZONE",
  "TZID:Europe/Lisbon",
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:+0000",
  "TZOFFSETTO:+0100",
  "TZNAME:WEST",
  "DTSTART:19700329T010000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0000",
  "TZNAME:WET",
  "DTSTART:19701025T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
  "END:STANDARD",
  "END:VTIMEZONE",
];

const encoder = new TextEncoder();
const byteLength = (s: string): number => encoder.encode(s).length;

/** RFC 5545 §3.3.11 TEXT escaping. CRLF, CR and LF all become `\n`. */
export function escapeText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/**
 * Folds one content line to physical lines of at most 75 octets (the continuation's leading space
 * included), joined with CRLF + space. Cuts only between code points, so a multi-byte character
 * (accented letters, emoji) is never split.
 */
export function foldLine(line: string, limit = 75): string {
  if (byteLength(line) <= limit) return line;
  const out: string[] = [];
  let current = "";
  let currentBytes = 0;
  let max = limit;
  for (const ch of line) {
    const b = byteLength(ch);
    if (currentBytes + b > max) {
      out.push(current);
      current = "";
      currentBytes = 0;
      max = limit - 1; // continuation lines start with one space
    }
    current += ch;
    currentBytes += b;
  }
  out.push(current);
  return out.join("\r\n ");
}

/** Inverse of folding (for tests and readers): removes CRLF + one space/tab. */
export function unfold(text: string): string {
  return text.replace(/\r\n[ \t]/g, "");
}

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

function toDate(value: Date | string): Date {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) throw new Error(`ics: invalid date ${String(value)}`);
  return d;
}

/** `20261210T100000Z` */
export function formatUtc(value: Date | string): string {
  const d = toDate(value);
  return (
    `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

function formatLocal(value: Date | string, timeZone: string): string {
  const p = zonedParts(toDate(value), timeZone);
  return `${pad(p.year, 4)}${pad(p.month)}${pad(p.day)}T${pad(p.hour)}${pad(p.minute)}${pad(p.second)}`;
}

/**
 * A Lisbon date-time property. The hour repeated when the clocks go back (01:00–01:59 on the last
 * Sunday of October) is read by RFC 5545 §3.3.5 as its first pass, so an instant in the second
 * pass (WET) would move an hour earlier; that one instant is written in UTC instead (a property
 * may mix forms). Every other time keeps `TZID=Europe/Lisbon`.
 */
function lisbonTime(prop: "DTSTART" | "DTEND", instant: Date): string {
  const local = formatLocal(instant, LISBON_TZID);
  const hourBefore = formatLocal(new Date(instant.getTime() - 3_600_000), LISBON_TZID);
  return local === hourBefore
    ? `${prop}:${formatUtc(instant)}`
    : `${prop};TZID=${LISBON_TZID}:${local}`;
}

const compactDate = (isoDate: string): string => isoDate.replace(/-/g, "");

/** A value that must be one token on one line (UID, e-mail, URL): no whitespace or controls. */
function token(kind: string, value: string): string {
  if (value.length === 0 || /[\s\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`ics: invalid ${kind}`);
  }
  return value;
}

/** A parameter value: always quoted; DQUOTE and control characters removed (§3.2). */
function paramValue(value: string): string {
  return `"${value.replace(/["\u0000-\u001f\u007f]/g, "").trim()}"`;
}

function party(prop: "ORGANIZER" | "ATTENDEE", p: InviteParty, extra: string[]): string {
  const params = [...(p.name && p.name.trim() ? [`CN=${paramValue(p.name)}`] : []), ...extra];
  return `${prop}${params.map((x) => `;${x}`).join("")}:mailto:${token("e-mail", p.email)}`;
}

/** Builds the iTIP message. Throws only on programmer error (bad date, whitespace in a UID). */
export function buildInvite(input: BuildInviteInput): string {
  const start = toDate(input.startsAt);
  const end = toDate(input.endsAt);
  const lisbon = !input.allDay && input.timezone === LISBON_TZID;

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    `PRODID:${escapeText(icsProdid())}`,
    "VERSION:2.0",
    "CALSCALE:GREGORIAN",
    `METHOD:${input.method}`,
  ];
  if (lisbon) lines.push(...LISBON_VTIMEZONE);

  lines.push(
    "BEGIN:VEVENT",
    `UID:${token("uid", input.uid)}`,
    `SEQUENCE:${Math.max(0, Math.trunc(input.sequence))}`,
  );
  lines.push(`DTSTAMP:${formatUtc(input.dtstamp)}`);

  if (input.allDay) {
    const first = localDate(start, input.timezone);
    const last = localDate(end, input.timezone);
    const after = addDays(last < first ? first : last, 1);
    lines.push(
      `DTSTART;VALUE=DATE:${compactDate(first)}`,
      `DTEND;VALUE=DATE:${compactDate(after)}`,
    );
  } else if (lisbon) {
    lines.push(lisbonTime("DTSTART", start), lisbonTime("DTEND", end));
  } else {
    lines.push(`DTSTART:${formatUtc(start)}`, `DTEND:${formatUtc(end)}`);
  }

  lines.push(`SUMMARY:${escapeText(input.title)}`);
  const description = [input.descriptionText?.trim() || null, input.url || null]
    .filter(Boolean)
    .join("\n\n");
  if (description) lines.push(`DESCRIPTION:${escapeText(description)}`);
  if (input.location && input.location.trim())
    lines.push(`LOCATION:${escapeText(input.location.trim())}`);
  if (input.url) lines.push(`URL:${token("url", input.url)}`);

  lines.push(party("ORGANIZER", input.organizer, []));
  lines.push(
    party("ATTENDEE", input.attendee, [
      "ROLE=REQ-PARTICIPANT",
      "PARTSTAT=NEEDS-ACTION",
      "RSVP=TRUE",
    ]),
  );

  lines.push(input.method === "CANCEL" ? "STATUS:CANCELLED" : "STATUS:CONFIRMED");
  lines.push(input.allDay ? "TRANSP:TRANSPARENT" : "TRANSP:OPAQUE");

  const remind = input.remindMinutesBefore;
  if (
    input.method === "REQUEST" &&
    remind !== undefined &&
    remind !== null &&
    Number.isFinite(remind) &&
    remind >= 0
  ) {
    lines.push(
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeText(input.title)}`,
      `TRIGGER:-PT${Math.round(remind)}M`,
      "END:VALARM",
    );
  }

  lines.push("END:VEVENT", "END:VCALENDAR");
  return lines.map((l) => foldLine(l)).join("\r\n") + "\r\n";
}
