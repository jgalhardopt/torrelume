/**
 * The pure arithmetic behind `/calendario`: which day an event sits on (in the
 * instance's zone, `APP_TIMEZONE`),
 * the week around a date, the agenda's day groups and the words for a day or a time span. No
 * `server-only`, no React: the page (server) and the calendar view (client) both use it, and it
 * reads the same whatever zone the browser or the server runs in.
 *
 * Dates are `YYYY-MM-DD` strings and move by calendar arithmetic (`addDays`), never by adding
 * 24 h, so a week across a clock change still has seven days that start at local midnight.
 */
import { tr } from "@/i18n/calendar";
import { langTag, locale, timeZone, type Locale } from "@/i18n/config";
import type { Tables } from "@/lib/db/types";

import { addDays, localDate, localTime } from "./time";

/** How far the agenda list looks ahead by default (the `30 dias` view). */
export const AGENDA_DAYS = 30;

/** The fields of a `calendar_events` row the view reads. */
export type CalendarEventView = Pick<
  Tables<"calendar_events">,
  | "id"
  | "title"
  | "starts_at"
  | "ends_at"
  | "all_day"
  | "timezone"
  | "status"
  | "invite_status"
  | "location"
  | "project_id"
  | "task_id"
>;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** True for a real `YYYY-MM-DD` (rejects `2026-02-30`). */
export function isDateString(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  return addDays(value, 0) === value;
}

/** The Monday of the week `date` falls in (ISO weeks: Monday first). */
export function weekStart(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
  return addDays(date, -((weekday + 6) % 7));
}

/** The seven dates of the week starting `start`. */
export function weekDays(start: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

// ---- views ------------------------------------------------------------------------------

/**
 * The five ways `/calendario` reads (`?vista=`): the week grid (default), the month grid, and the
 * agenda list from today for 7, 30 or 90 days.
 */
export type CalendarVista = "semana" | "mes" | "7d" | "30d" | "90d";

/** The view switch, in order, with its words. */
export const CALENDAR_VISTAS: readonly { readonly vista: CalendarVista; readonly label: string }[] =
  [
    { vista: "semana", label: tr("Week") },
    { vista: "mes", label: tr("Month") },
    { vista: "7d", label: tr("7 days") },
    { vista: "30d", label: tr("30 days") },
    { vista: "90d", label: tr("3 months") },
  ];

/**
 * How many days each list view covers, from today. "3 meses" is a fixed 90 days, not "until the
 * same date three months later": three calendar months can be 92 days, and across the October
 * clock change 92 days and one hour, which `listEvents` refuses (`LIST_MAX_DAYS` = 92, counted in
 * milliseconds). Ninety days never reaches it, and the words stay the same every day of the year.
 */
export const AGENDA_VISTA_DAYS = { "7d": 7, "30d": 30, "90d": 90 } as const;

export type AgendaVista = keyof typeof AGENDA_VISTA_DAYS;

/** The list views' title and empty-state words: `próximos 7 dias`, `próximos 3 meses`. */
export const AGENDA_VISTA_SPAN: Readonly<Record<AgendaVista, string>> = {
  "7d": tr("7 days"),
  "30d": tr("30 days"),
  "90d": tr("3 months"),
};

/** True for the three list views. */
export function isAgendaVista(vista: CalendarVista): vista is AgendaVista {
  return vista in AGENDA_VISTA_DAYS;
}

/** `?vista=` as the page gets it: a known view, else `semana` (absent, repeated or unknown). */
export function parseVista(value: unknown): CalendarVista {
  if (typeof value !== "string") return "semana";
  return CALENDAR_VISTAS.some((v) => v.vista === value) ? (value as CalendarVista) : "semana";
}

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** `?mes=` as the page gets it: a real `YYYY-MM`, else null. */
export function parseMonth(value: unknown): string | null {
  return typeof value === "string" && MONTH_RE.test(value) ? value : null;
}

/** `?semana=` as the page gets it: a real `YYYY-MM-DD`, else null. */
export function parseDate(value: unknown): string | null {
  return typeof value === "string" && isDateString(value) ? value : null;
}

/** The month (`YYYY-MM`) `date` falls in. */
export function monthOf(date: string): string {
  return date.slice(0, 7);
}

/** `YYYY-MM` + `months` (December + 1 is January of the next year). */
export function addMonths(month: string, months: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  return `${String(year).padStart(4, "0")}-${String(index - year * 12 + 1).padStart(2, "0")}`;
}

/** The first day of `month`. */
export function monthStart(month: string): string {
  return `${month}-01`;
}

/** The last day of `month` (28, 29, 30 or 31). */
export function monthEnd(month: string): string {
  return addDays(monthStart(addMonths(month, 1)), -1);
}

/**
 * The days the month grid draws: whole Monday-to-Sunday weeks from the week of the 1st to the
 * week of the last day, so 28, 35 or 42 days, the days of the months around it included.
 */
export function monthGridDays(month: string): string[] {
  const first = weekStart(monthStart(month));
  const last = addDays(weekStart(monthEnd(month)), 6);
  const out: string[] = [];
  for (let day = first; day <= last; day = addDays(day, 1)) out.push(day);
  return out;
}

/**
 * The span `[from, to)` the page reads for a view (dates, local midnights): the week, the month
 * grid's whole weeks, or today and the next N - 1 days. `semana` and `mes` are the URL's anchors
 * (already parsed); without one the view opens on today's week or month.
 */
export function viewRange(
  vista: CalendarVista,
  anchors: {
    readonly today: string;
    readonly semana?: string | null;
    readonly mes?: string | null;
  },
): { from: string; to: string } {
  const { today } = anchors;
  if (vista === "semana") {
    const from = weekStart(anchors.semana ?? today);
    return { from, to: addDays(from, 7) };
  }
  if (vista === "mes") {
    const days = monthGridDays(anchors.mes ?? monthOf(today));
    return { from: days[0]!, to: addDays(days[days.length - 1]!, 1) };
  }
  return { from: today, to: addDays(today, AGENDA_VISTA_DAYS[vista]) };
}

const CALENDAR_PATH = "/calendario";

/**
 * The URL of a view. `semana` is the default and stays out of the URL (`/calendario`,
 * `/calendario?semana=…`); a month is `?vista=mes&mes=YYYY-MM`. Without an
 * anchor a view opens on today.
 */
export function calendarHref(target: {
  readonly vista?: CalendarVista;
  readonly semana?: string | null;
  readonly mes?: string | null;
}): string {
  const vista = target.vista ?? "semana";
  const params = new URLSearchParams();
  if (vista !== "semana") params.set("vista", vista);
  if (vista === "semana" && target.semana) params.set("semana", target.semana);
  if (vista === "mes" && target.mes) params.set("mes", target.mes);
  const query = params.toString();
  return query ? `${CALENDAR_PATH}?${query}` : CALENDAR_PATH;
}

/**
 * The first and last day an event covers, in the instance's zone. An all-day event stores local midnight of its
 * first and of its last day (inclusive), in its own zone. A timed event ends on the day of its last
 * minute: one that ends at midnight does not spill into the next day.
 */
export function eventSpan(event: CalendarEventView): { first: string; last: string } {
  if (event.all_day) {
    const zone = event.timezone || timeZone();
    return {
      first: localDate(new Date(event.starts_at), zone),
      last: localDate(new Date(event.ends_at), zone),
    };
  }
  const start = new Date(event.starts_at);
  const end = new Date(event.ends_at);
  const lastInstant = end > start ? new Date(end.getTime() - 1) : start;
  const zone = timeZone();
  return { first: localDate(start, zone), last: localDate(lastInstant, zone) };
}

/** True when the event covers `date`. */
export function coversDay(event: CalendarEventView, date: string): boolean {
  const { first, last } = eventSpan(event);
  return first <= date && date <= last;
}

/** All-day first, then by start, then by title: the order inside one day. */
export function compareInDay(a: CalendarEventView, b: CalendarEventView): number {
  if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
  const byStart = new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime();
  if (byStart !== 0) return byStart;
  return a.title.localeCompare(b.title, langTag());
}

/** For each of `days`, the events that cover it, in day order. */
export function eventsByDay<E extends CalendarEventView>(
  events: readonly E[],
  days: readonly string[],
): Map<string, E[]> {
  const out = new Map<string, E[]>(days.map((day) => [day, []]));
  for (const event of events) {
    const { first, last } = eventSpan(event);
    for (const day of days) {
      if (first <= day && day <= last) out.get(day)!.push(event);
    }
  }
  for (const list of out.values()) list.sort(compareInDay);
  return out;
}

/** The agenda: from `today`, `AGENDA_DAYS` days, only the days that have something. */
export function agendaGroups<E extends CalendarEventView>(
  events: readonly E[],
  today: string,
  days = AGENDA_DAYS,
): { day: string; events: E[] }[] {
  const range = Array.from({ length: days }, (_, i) => addDays(today, i));
  const byDay = eventsByDay(events, range);
  return range.flatMap((day) => {
    const list = byDay.get(day) ?? [];
    return list.length > 0 ? [{ day, events: list }] : [];
  });
}

/** Keep cancelled events only when asked. */
export function visibleEvents<E extends CalendarEventView>(
  events: readonly E[],
  showCancelled: boolean,
): E[] {
  return showCancelled ? [...events] : events.filter((e) => e.status !== "cancelled");
}

// ---- words -----------------------------------------------------------------------------------------

// Fixed tables, as `@/lib/format` does: ICU's short forms differ between runtimes ("7/12" in one,
// "7 de dez." in another), and the server and the browser must agree. Day first and the month as a
// word in every language, so a date cannot be read the wrong way round.
interface Words {
  readonly months: readonly string[];
  readonly monthsLong: readonly string[];
  /** Sunday first, as `Date.getUTCDay` counts. */
  readonly weekdays: readonly string[];
  readonly weekdaysLong: readonly string[];
}

const WORDS: Readonly<Record<Locale, Words>> = {
  en: {
    months: "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" "),
    monthsLong:
      "January February March April May June July August September October November December".split(
        " ",
      ),
    weekdays: "Sun Mon Tue Wed Thu Fri Sat".split(" "),
    weekdaysLong: "Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(" "),
  },
  pt: {
    months: "jan fev mar abr mai jun jul ago set out nov dez".split(" "),
    monthsLong:
      "janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro".split(
        " ",
      ),
    weekdays: "dom seg ter qua qui sex sáb".split(" "),
    weekdaysLong:
      "Domingo Segunda-feira Terça-feira Quarta-feira Quinta-feira Sexta-feira Sábado".split(" "),
  },
};

const words = (): Words => WORDS[locale()];

const parts = (date: string): { y: number; m: number; d: number; weekday: number } => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return { y, m, d, weekday: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
};

/** `Mon`, `seg` */
export function weekdayShort(date: string): string {
  return words().weekdays[parts(date).weekday]!;
}

/** `7 Dec`, `7 dez` */
export function dayMonth(date: string): string {
  const { m, d } = parts(date);
  return `${d} ${words().months[m - 1]}`;
}

/** `7 Dec 2026`, `7 dez 2026` */
export function dayMonthYear(date: string): string {
  return `${dayMonth(date)} ${parts(date).y}`;
}

/** The day in a short message (Telegram, the scheduled list): `7 Dec`, `07/12`. */
export function dayInMessage(date: string): string {
  const { m, d } = parts(date);
  return tr("{day} {month}", {
    day: d,
    month: words().months[m - 1],
    dd: date.slice(8, 10),
    mm: date.slice(5, 7),
  });
}

/** `Thursday, 10 December 2026`, `quinta-feira, 10 de dezembro de 2026` */
export function fullDate(date: string): string {
  const { y, m, d, weekday } = parts(date);
  const name = words().weekdaysLong[weekday]!;
  return tr("{weekday}, {day} {month} {year}", {
    weekday: locale() === "en" ? name : name.toLocaleLowerCase(langTag()),
    day: d,
    month: words().monthsLong[m - 1],
    year: y,
  });
}

/** The agenda's day heading: `Today, 7 Dec`, `Tomorrow, 8 Dec`, else `Wednesday, 9 Dec`. */
export function agendaDayLabel(date: string, today: string): string {
  if (date === today) return tr("Today, {date}", { date: dayMonth(date) });
  if (date === addDays(today, 1)) return tr("Tomorrow, {date}", { date: dayMonth(date) });
  return `${words().weekdaysLong[parts(date).weekday]}, ${dayMonth(date)}`;
}

/** The week's title: `7–13 Dec 2026`, `28 Dec 2026 – 3 Jan 2027`. */
export function weekLabel(start: string): string {
  const end = addDays(start, 6);
  if (start.slice(0, 7) === end.slice(0, 7)) {
    return `${parts(start).d}–${dayMonthYear(end)}`;
  }
  if (start.slice(0, 4) === end.slice(0, 4)) {
    return `${dayMonth(start)} – ${dayMonthYear(end)}`;
  }
  return `${dayMonthYear(start)} – ${dayMonthYear(end)}`;
}

/**
 * The time words of an event on one of its days, in the instance's zone: `All day`, `10:00–11:00`,
 * and for a timed event over midnight `from 22:00` / `until 02:00` / `All day` on the days between.
 */
export function timeLabel(event: CalendarEventView, date: string): string {
  if (event.all_day) return tr("All day");
  const { first, last } = eventSpan(event);
  const zone = timeZone();
  const start = localTime(new Date(event.starts_at), zone);
  const end = localTime(new Date(event.ends_at), zone);
  if (first === last) return `${start}–${end}`;
  if (date === first) return tr("from {start}", { start });
  if (date === last) return tr("until {end}", { end });
  return tr("All day");
}

/** A month in a sentence: `December 2026`, `dezembro de 2026`. */
export function monthWords(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return tr("{month} {year}", { month: words().monthsLong[m - 1], year: y });
}

/** The month grid's title: `December 2026`, `Dezembro de 2026`. */
export function monthLabel(month: string): string {
  const text = monthWords(month);
  return text.charAt(0).toLocaleUpperCase(langTag()) + text.slice(1);
}

/** The day of the month, as the month grid's cell shows it: `9`. */
export function dayOfMonth(date: string): number {
  return parts(date).d;
}

/** Monday to Sunday, the month grid's column heads. */
export function weekColumns(): readonly string[] {
  const names = words().weekdays;
  return [...names.slice(1), names[0]!];
}
