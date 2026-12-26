/**
 * ADR-0027 A2 — the pure half of the links between the agenda, Correio and the people of
 * ADR-0027. Safe in the browser: no database, no IMAP.
 *
 *   - "Como correu?": when an event has ended, and the meeting's prefill (start, duration);
 *   - a linked email: its Message-ID in the stored shape, its direction, the row's bounded columns;
 *   - the project suggestion's order.
 */
import { langTag, timeZone } from "@/i18n/config";
import { addDays, localDate, zonedMidnight } from "@/lib/calendar/time";

/** What "Como correu?" needs to know about an event. */
export interface EventTiming {
  readonly starts_at: string;
  readonly ends_at: string;
  readonly all_day: boolean;
  readonly timezone?: string | null;
}

/**
 * The instant the event is over. A timed event ends at `ends_at` (exclusive); an all-day event's
 * `ends_at` is its LAST day's midnight (ADR-0023 D6), so it is over at the midnight after it.
 */
export function eventEndInstant(event: EventTiming): Date {
  if (!event.all_day) return new Date(event.ends_at);
  const zone = event.timezone || timeZone();
  return zonedMidnight(addDays(localDate(new Date(event.ends_at), zone), 1), zone);
}

export function eventHasEnded(event: EventTiming, now: Date = new Date()): boolean {
  return eventEndInstant(event).getTime() <= now.getTime();
}

/** The meeting's length in minutes (0–1440), or null for an all-day event (no clock length). */
export function eventDurationMin(event: EventTiming): number | null {
  if (event.all_day) return null;
  const ms = new Date(event.ends_at).getTime() - new Date(event.starts_at).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.min(1440, Math.round(ms / 60_000));
}

/** `check (mail_message_id ~ '^<[^<>\s]+>$' and char_length ≤ 998)`, from what a server sent. */
export function normaliseMessageId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (value.length === 0) return null;
  if (!value.startsWith("<")) value = `<${value}`;
  if (!value.endsWith(">")) value = `${value}>`;
  return value.length <= 998 && /^<[^<>\s]+>$/.test(value) ? value : null;
}

/** The address part, lowercased, or null when there is none. */
export function plainAddress(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  return value.includes("@") ? value : null;
}

/** `tomas@fennimoor.example` → `fennimoor.example`. */
export function domainOf(address: string): string | null {
  const at = address.lastIndexOf("@");
  if (at < 0) return null;
  const domain = address
    .slice(at + 1)
    .trim()
    .toLowerCase();
  return domain.length > 0 ? domain : null;
}

/** `out` when one of the owner's own accounts sent it, `in` otherwise. */
export function emailDirection(
  from: string | null,
  ownAddresses: ReadonlySet<string>,
): "in" | "out" {
  return from !== null && ownAddresses.has(from) ? "out" : "in";
}

/**
 * Everyone the email is with (the people put on the interaction): the sender and the recipients,
 * or only the recipients for the owner's own mail. The owner's own addresses never count.
 */
export function counterpartAddresses(
  from: string | null,
  recipients: readonly string[],
  ownAddresses: ReadonlySet<string>,
): string[] {
  const outgoing = from !== null && ownAddresses.has(from);
  const list = outgoing ? recipients : [...(from === null ? [] : [from]), ...recipients];
  return [...new Set(list.filter((a) => !ownAddresses.has(a)))];
}

/**
 * Whose address the project is suggested from: the sender for incoming mail; for the owner's own mail
 * (sent from one of his accounts) the recipients. A cc'd person never outranks the sender.
 */
export function suggestionAddresses(
  from: string | null,
  recipients: readonly string[],
  ownAddresses: ReadonlySet<string>,
): string[] {
  const outgoing = from !== null && ownAddresses.has(from);
  if (!outgoing) return from === null ? [] : [from];
  return [...new Set(recipients.filter((a) => !ownAddresses.has(a)))];
}

/** Text that fits a column: one line, trimmed, cut at `max`; null when blank. */
export function fitText(raw: string | null | undefined, max: number): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.replace(/\s+/g, " ").trim().slice(0, max).trimEnd();
  return value.length === 0 ? null : value;
}

/** A project suggested for an email, and why. */
export interface ProjectSuggestion {
  readonly id: string;
  readonly name: string;
  /** `contact`: a known person's address; `organization`: their organisation's domain. */
  readonly reason: "contact" | "organization";
  /** The person (or organisation) the suggestion comes from, for the label. */
  readonly via: string;
  /** The person is the project's principal contact. */
  readonly primary: boolean;
  /** The project's last change, for the order. */
  readonly updated_at: string;
}

/**
 * The order the picker shows: a person's projects before an organisation's, the projects where
 * they are the principal contact first, then the most recently changed. One entry per project.
 */
export function rankSuggestions(list: readonly ProjectSuggestion[]): ProjectSuggestion[] {
  const sorted = [...list].sort(
    (a, b) =>
      Number(b.reason === "contact") - Number(a.reason === "contact") ||
      Number(b.primary) - Number(a.primary) ||
      b.updated_at.localeCompare(a.updated_at) ||
      a.name.localeCompare(b.name, langTag()),
  );
  const seen = new Set<string>();
  return sorted.filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true)));
}
