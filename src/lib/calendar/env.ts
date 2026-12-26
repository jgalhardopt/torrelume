import { tr } from "@/i18n/calendar";
import "server-only";

import { z } from "zod";

/**
 * The calendar's SMTP settings (ADR-0023 D3). Server only: `CALENDAR_SMTP_PASS` is a
 * secret. The app has no central env module (see `src/lib/supabase/env.ts`), so this follows the
 * house rule for env readers: a function, never parsed at import, with the env injectable for
 * tests. Missing or invalid values come back as a reason, never a throw, so a broken mail setup
 * fails the invite and never the event.
 *
 * Own names, not GoTrue's `SMTP_*`: the login mail and the calendar can change independently.
 */

export const CALENDAR_ENV_NAMES = [
  "CALENDAR_SMTP_HOST",
  "CALENDAR_SMTP_PORT",
  "CALENDAR_SMTP_USER",
  "CALENDAR_SMTP_PASS",
  "CALENDAR_FROM",
  "CALENDAR_INVITE_TO",
] as const;

export interface MailAddress {
  email: string;
  name: string | null;
}

export interface CalendarMailConfig {
  host: string;
  port: number;
  /** true on 465 (implicit TLS); any other port must upgrade with STARTTLS. */
  secure: boolean;
  user: string;
  pass: string;
  /** From header and iTIP ORGANIZER. */
  from: MailAddress;
  /** The owner's own address: To header and iTIP ATTENDEE. */
  inviteTo: MailAddress;
}

export type CalendarMailConfigResult =
  { ok: true; config: CalendarMailConfig } | { ok: false; error: string };

const email = z.email();

/** `Name <a@b.example>`, `"Name" <a@b.example>` or a bare `a@b.example`. Null when it is none of those. */
export function parseMailbox(value: string): MailAddress | null {
  const trimmed = value.trim();
  const angled = /^(?:"?([^"<>]*?)"?\s*)?<([^<>\s]+)>$/.exec(trimmed);
  const address = angled ? angled[2]! : trimmed;
  if (!email.safeParse(address).success) return null;
  const name = angled?.[1]?.trim() || null;
  return { email: address, name };
}

const nonEmpty = z.string().trim().min(1);
const schema = z.object({
  CALENDAR_SMTP_HOST: nonEmpty.regex(/^[A-Za-z0-9.-]+$/, "not a host name"),
  CALENDAR_SMTP_PORT: z.coerce.number().int().min(1).max(65535),
  CALENDAR_SMTP_USER: nonEmpty,
  CALENDAR_SMTP_PASS: z.string().min(1),
  CALENDAR_FROM: nonEmpty,
  CALENDAR_INVITE_TO: nonEmpty,
});

/**
 * Reads and validates the six variables. The error names the variables that are missing or wrong,
 * never a value (so it is safe to store in `calendar_events.invite_error` and to log).
 */
export function calendarMailConfig(
  env: Record<string, string | undefined> = process.env,
): CalendarMailConfigResult {
  const missing = CALENDAR_ENV_NAMES.filter((n) => !env[n] || env[n]!.trim().length === 0);
  if (missing.length > 0) {
    return {
      ok: false,
      error: tr("Missing email configuration: {value}", { value: missing.join(", ") }),
    };
  }
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const bad = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))];
    return {
      ok: false,
      error: tr("Invalid email configuration: {value}", { value: bad.join(", ") }),
    };
  }
  const v = parsed.data;
  const from = parseMailbox(v.CALENDAR_FROM);
  const inviteTo = parseMailbox(v.CALENDAR_INVITE_TO);
  const bad = [...(from ? [] : ["CALENDAR_FROM"]), ...(inviteTo ? [] : ["CALENDAR_INVITE_TO"])];
  if (!from || !inviteTo) {
    return {
      ok: false,
      error: tr("Invalid email configuration: {value}", { value: bad.join(", ") }),
    };
  }
  return {
    ok: true,
    config: {
      host: v.CALENDAR_SMTP_HOST,
      port: v.CALENDAR_SMTP_PORT,
      secure: v.CALENDAR_SMTP_PORT === 465,
      user: v.CALENDAR_SMTP_USER,
      pass: v.CALENDAR_SMTP_PASS,
      // The sender's name in the inbox and in the invitation; an address alone gets the app's.
      from: from.name === null ? { ...from, name: tr("{app} calendar") } : from,
      inviteTo,
    },
  };
}
