/**
 * `<input type="datetime-local">` speaks wall-clock time with no zone; the database and every
 * contract in docs/02 speak ISO-8601 with an offset. These two functions are the only place that
 * conversion happens.
 *
 * The wall clock is the **instance's** (`APP_TIMEZONE`), not the browser's: every date the app
 * shows is in that zone, so a deadline typed as 17:00 has to come back as 17:00 on any device.
 */
import { timeZone } from "@/i18n/config";
import { localDate, localTime, zonedDateTime } from "@/lib/calendar/time";

/** ISO string → `YYYY-MM-DDTHH:mm` in the instance's zone. Invalid input → "". */
export function toLocalInput(iso: string | null): string {
  if (iso === null) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const zone = timeZone();
  return `${localDate(date, zone)}T${localTime(date, zone)}`;
}

const LOCAL_INPUT = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/;

/** `YYYY-MM-DDTHH:mm` in the instance's zone → ISO string. Empty or invalid input → `null`. */
export function fromLocalInput(value: string): string | null {
  const match = LOCAL_INPUT.exec(value.trim());
  if (match === null) return null;
  const [, date = "", time = ""] = match;
  // Refuses what is not on a calendar or a clock (31 February, 25:00).
  if (Number.isNaN(Date.parse(`${date}T${time}:00Z`))) return null;
  if (new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) return null;
  return zonedDateTime(date, time, timeZone()).toISOString();
}
