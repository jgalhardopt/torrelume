/**
 * The briefing's "Agenda de hoje" (ADR-0023 amendment, docs/02 §4 addendum
 * "Briefing: agenda_today"). Pure: rows in, section out, so the day window and the content are
 * tested with fixtures and a frozen `now`. The Agent API service (`src/lib/agent-api/service.ts`)
 * reads the rows through the calendar service and degrades the section to `null` when it cannot.
 *
 * "Today" is the owner's day in the instance's zone: from local midnight to the next, found by
 * calendar arithmetic (`addDays` + `zonedMidnight`), never by adding 24 h, so the day is 23 or 25
 * hours long when the clocks change.
 */
import { z } from "zod";

import { timeZone } from "@/i18n/config";

import { addDays, localDate, zonedMidnight } from "./time";
import { compareInDay, coversDay, timeLabel, type CalendarEventView } from "./view";

/** At most this many events are listed; `total` still counts them all. */
export const AGENDA_TODAY_MAX = 20;

export interface LisbonDayWindow {
  /** `YYYY-MM-DD`, the local date of `now`. */
  date: string;
  /** Local midnight at the start of `date`. */
  from: Date;
  /** Local midnight at the start of the next day (exclusive). */
  to: Date;
}

/** The calendar day `now` falls in, in the instance's zone, as `[from, to)`. */
export function lisbonDayWindow(now: Date): LisbonDayWindow {
  const zone = timeZone();
  const date = localDate(now, zone);
  return {
    date,
    from: zonedMidnight(date, zone),
    to: zonedMidnight(addDays(date, 1), zone),
  };
}

export const agendaTodayEventSchema = z.object({
  id: z.string(),
  title: z.string(),
  starts_at: z.string(),
  ends_at: z.string(),
  all_day: z.boolean(),
  location: z.string().nullable(),
  /** Today's time words in the instance's language: `09:30–10:00`, `All day`, `from 22:00`, `until 02:00`. */
  time_pt: z.string(),
  task_id: z.string().nullable(),
  /** The linked task's title; null when there is no link or the task is gone. */
  task_title: z.string().nullable(),
  /** The linked task carries a colleague's words, this title among them (ADR-0032 D7). */
  task_colleague_text: z.boolean(),
});
export type AgendaTodayEvent = z.infer<typeof agendaTodayEventSchema>;

export const agendaTodaySectionSchema = z.object({
  date: z.iso.date(),
  /** The zone `date` and `time_pt` are in: the instance's. */
  timezone: z.string(),
  /** All-day first, then by start (then title); at most `AGENDA_TODAY_MAX`. */
  events: z.array(agendaTodayEventSchema).max(AGENDA_TODAY_MAX),
  /** How many events today has, before the cap. */
  total: z.number().int().nonnegative(),
});
export type AgendaTodaySection = z.infer<typeof agendaTodaySectionSchema>;

/**
 * Today's agenda from the rows the calendar service returned for the day window. Cancelled events
 * are left out, and so is an event the window query let through that does not cover `date` (a timed
 * event ending at midnight belongs to the day before). `task_title` is null here; the service fills
 * it with `withTaskTitles` for the events that made the cut.
 */
export function buildAgendaToday(
  events: readonly CalendarEventView[],
  date: string,
): AgendaTodaySection {
  const today = events
    .filter((event) => event.status !== "cancelled" && coversDay(event, date))
    .sort(compareInDay);
  return {
    date,
    timezone: timeZone(),
    total: today.length,
    events: today.slice(0, AGENDA_TODAY_MAX).map((event) => ({
      id: event.id,
      title: event.title,
      starts_at: event.starts_at,
      ends_at: event.ends_at,
      all_day: event.all_day,
      location: event.location,
      time_pt: timeLabel(event, date),
      task_id: event.task_id,
      task_title: null,
      task_colleague_text: false,
    })),
  };
}

export type LinkedTask = { readonly title: string; readonly edited_by?: string | null };

/** The section with the linked tasks' titles filled in. */
export function withTaskTitles(
  section: AgendaTodaySection,
  tasks: ReadonlyMap<string, LinkedTask>,
): AgendaTodaySection {
  return {
    ...section,
    events: section.events.map((event) => {
      const task = event.task_id === null ? undefined : tasks.get(event.task_id);
      return {
        ...event,
        task_title: task?.title ?? null,
        task_colleague_text: task !== undefined && (task.edited_by ?? null) !== null,
      };
    }),
  };
}
