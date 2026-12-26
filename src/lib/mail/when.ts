/**
 * Correio — a moment as its messages write it, in the instance's zone and language. Pure, safe in
 * the browser ("Scheduled", the composer) and on the server (the outbox's Telegram lines).
 */
import { timeZone } from "@/i18n/config";
import { tr } from "@/i18n/mail";
import { localDate, localTime } from "@/lib/calendar/time";
import { dayInMessage, dayMonthYear } from "@/lib/calendar/view";

/** "11 Dec at 09:00", "11/12 às 09:00". */
export function momentPhrase(iso: string): string {
  const at = new Date(iso);
  const zone = timeZone();
  return tr("{date} at {time}", {
    date: dayInMessage(localDate(at, zone)),
    time: localTime(at, zone),
  });
}

/** "10 Dec 2026, 10:00", "10/12/26, 10:00": the date above a quoted message. "" when unreadable. */
export function quotedMoment(iso: string | null): string {
  const at = iso ? new Date(iso) : null;
  if (at === null || Number.isNaN(at.getTime())) return "";
  const zone = timeZone();
  const day = localDate(at, zone);
  return tr("{date}, {time}", {
    date: dayMonthYear(day),
    dd: day.slice(8, 10),
    mm: day.slice(5, 7),
    yy: day.slice(2, 4),
    time: localTime(at, zone),
  });
}
