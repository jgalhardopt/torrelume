/**
 * What names an install in the invitations it sends (ADR-0023 D6): the domain of a new event's
 * iCalendar UID and the PRODID of the file. Server only by use: `CALENDAR_UID_DOMAIN` never reaches
 * the browser.
 *
 * A UID is written once, on the event's row, and every later invitation, update and cancellation
 * reads it from there (`event.uid`). So changing the site address, or this variable, never breaks the
 * link between an event and the copy in somebody's calendar; it only names the events made after it.
 */
import { appName, locale } from "@/i18n/config";
import { siteHostname } from "@/lib/site-url";

/** The part after the `@` that `calendar_events.uid` accepts (migration 100). */
const UID_DOMAIN = /^[A-Za-z0-9.-]{1,253}$/;

/** `CALENDAR_UID_DOMAIN`, else the site's own host name (never a port or an IPv6 literal). */
export function uidDomain(): string {
  const chosen = process.env.CALENDAR_UID_DOMAIN?.trim() ?? "";
  if (UID_DOMAIN.test(chosen)) return chosen;
  const host = siteHostname();
  return UID_DOMAIN.test(host) ? host : "localhost";
}

/** `-//Torrelume//Calendar//EN` (RFC 5545 §3.7.3). Slashes would add a field, so the name loses them. */
export function icsProdid(): string {
  const name = appName()
    .replace(/[\u0000-\u001f\u007f/]+/g, " ")
    .trim();
  return `-//${name}//Calendar//${locale().toUpperCase()}`;
}
