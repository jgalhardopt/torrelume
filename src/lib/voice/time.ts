/**
 * Times as the voice reads them aloud (docs/02 §11.3 `time_pt`), in the instance's language and
 * time zone, and the day and month the limits count in (§11.1). Pure.
 */
import { timeZone } from "@/i18n/config";
import { addDays, localDate, zonedMidnight, zonedParts, zoneOffsetMs } from "@/lib/calendar/time";

import { callLanguage, type SpokenDate } from "./lang";

export interface TimeRange {
  readonly from: Date;
  readonly to: Date;
}

/** `10h30`, `9h` · `10:30 AM`, `9 AM`. */
export function spokenClock(instant: Date): string {
  const p = zonedParts(instant, timeZone());
  return callLanguage().clock(p.hour, p.minute);
}

function dateOf(instant: Date): SpokenDate {
  const { year, month, day } = zonedParts(instant, timeZone());
  return { year, month, day, weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}

/** `hoje`, `amanhã`, `ontem`, `sexta, 18 de dezembro` · `today`, …, `Friday, December 18`. */
export function spokenDay(iso: string, now: Date): string {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return iso;
  const language = callLanguage();
  const zone = timeZone();
  const day = localDate(instant, zone);
  const today = localDate(now, zone);
  if (day === today) return language.today;
  if (day === addDays(today, 1)) return language.tomorrow;
  if (day === addDays(today, -1)) return language.yesterday;
  const date = dateOf(instant);
  return language.longDate(date, date.year !== dateOf(now).year);
}

/** `amanhã às 10h30` · `tomorrow at 10:30 AM`. */
export function spokenTime(iso: string, now: Date): string {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return iso;
  return callLanguage().at(spokenDay(iso, now), spokenClock(instant));
}

/** `quinta, 11 de dezembro de 2026`: today's date for the system instruction. */
export function spokenToday(now: Date): string {
  return callLanguage().longDate(dateOf(now), true);
}

/** "+00:00" in winter, "+01:00" in summer (Lisbon); "-05:00", "+05:30" elsewhere. */
export function utcOffset(now: Date): string {
  const minutes = Math.round(zoneOffsetMs(now, timeZone()) / 60_000);
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

/** The time zone as people name it: "Lisboa" / "Lisbon", "New York", "UTC". */
export function zoneCity(): string {
  const zone = timeZone();
  return callLanguage().cities[zone] ?? (zone.split("/").at(-1) ?? zone).replace(/_/g, " ");
}

/** The instance's day of `now`: [from, to). */
export function dayRange(now: Date): TimeRange {
  const zone = timeZone();
  const date = localDate(now, zone);
  return { from: zonedMidnight(date, zone), to: zonedMidnight(addDays(date, 1), zone) };
}

/** The instance's month of `now`: [from, to). */
export function monthRange(now: Date): TimeRange {
  const zone = timeZone();
  const p = zonedParts(now, zone);
  const pad = (n: number) => String(n).padStart(2, "0");
  const first = `${p.year}-${pad(p.month)}-01`;
  const next = p.month === 12 ? `${p.year + 1}-01-01` : `${p.year}-${pad(p.month + 1)}-01`;
  return { from: zonedMidnight(first, zone), to: zonedMidnight(next, zone) };
}
