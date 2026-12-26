/**
 * The "Novo evento" / "Editar evento" form as plain data: the values a person
 * types (dates and times in the instance's zone, as strings), the checks made before anything is sent, and the
 * create input or the edit patch built from them. Pure, so it is tested without a browser.
 *
 * The service's zod schemas live in a server-only module, so the checks here are written out; the
 * server checks again (the action and the service), and its message is shown if it disagrees.
 *
 * Times are entered in the instance's zone (`APP_TIMEZONE`) whatever zone the browser is in: a date
 * and a time go through
 * `zonedDateTime`, never `new Date("…T10:00")`. An all-day event sends its first and last day as
 * `YYYY-MM-DD` (the last day inclusive, ADR-0023 D6).
 */
import { tr } from "@/i18n/calendar";
import { timeZone } from "@/i18n/config";
import type { CalendarEventInput, CalendarEventPatch } from "@/lib/calendar/service";
import { addDays, localDate, localTime, zonedDateTime } from "@/lib/calendar/time";
import { isDateString, type CalendarEventView } from "@/lib/calendar/view";

export const TITLE_MAX = 200;
export const LOCATION_MAX = 300;
export const DESCRIPTION_MAX = 8000;

/** The reminder choices, in minutes before the start. "" is none. */
export const REMIND_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "", label: tr("None") },
  { value: "10", label: tr("10 min before") },
  { value: "30", label: tr("30 min before") },
  { value: "60", label: tr("1 h before") },
  { value: "1440", label: tr("1 day before") },
];

export interface EventFormValues {
  title: string;
  /** First day, `YYYY-MM-DD`. */
  date: string;
  /** Last day, `YYYY-MM-DD`: the same as `date` unless the event runs over several days. */
  endDate: string;
  allDay: boolean;
  /** `HH:MM`, in the instance's zone. */
  startTime: string;
  endTime: string;
  location: string;
  description: string;
  /** Minutes before the start as a string, "" for none. */
  remind: string;
  projectId: string;
  taskId: string;
}

/** What an edited event looked like when the form opened (for the patch). */
export type EditableEvent = CalendarEventView & {
  description_md: string | null;
  remind_at: string | null;
};

export type EventFormField =
  "title" | "date" | "endDate" | "startTime" | "endTime" | "location" | "description";
export type EventFormErrors = Partial<Record<EventFormField, string>>;

/** A new event: today (or `date`), 09:00–10:00, no reminder. */
export function emptyForm(
  date: string,
  prefill: { title?: string; projectId?: string | null; taskId?: string | null } = {},
): EventFormValues {
  return {
    title: prefill.title ?? "",
    date,
    endDate: date,
    allDay: false,
    startTime: "09:00",
    endTime: "10:00",
    location: "",
    description: "",
    remind: "",
    projectId: prefill.projectId ?? "",
    taskId: prefill.taskId ?? "",
  };
}

/** Minutes between the reminder and the start, or null. */
export function remindMinutes(
  event: Pick<EditableEvent, "starts_at" | "remind_at">,
): number | null {
  if (event.remind_at === null) return null;
  return Math.round(
    (new Date(event.starts_at).getTime() - new Date(event.remind_at).getTime()) / 60_000,
  );
}

/** The form as it opens on an existing event (its dates and times in the instance's zone). */
export function formFromEvent(event: EditableEvent): EventFormValues {
  const here = timeZone();
  const zone = event.all_day ? event.timezone || here : here;
  const start = new Date(event.starts_at);
  const end = new Date(event.ends_at);
  const minutes = remindMinutes(event);
  return {
    title: event.title,
    date: localDate(start, zone),
    endDate: localDate(end, zone),
    allDay: event.all_day,
    startTime: event.all_day ? "09:00" : localTime(start, here),
    endTime: event.all_day ? "10:00" : localTime(end, here),
    location: event.location ?? "",
    description: event.description_md ?? "",
    remind: minutes === null ? "" : String(minutes),
    projectId: event.project_id ?? "",
    taskId: event.task_id ?? "",
  };
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const singleLine = (s: string): boolean => !/[\u0000-\u001f\u007f]/.test(s);

interface Times {
  starts_at: string;
  ends_at: string;
  all_day: boolean;
}

/** The start and end the values mean: ISO instants, or `YYYY-MM-DD` days when all-day. */
function timesOf(values: EventFormValues): Times {
  if (values.allDay) {
    return { starts_at: values.date, ends_at: values.endDate || values.date, all_day: true };
  }
  const zone = timeZone();
  return {
    starts_at: zonedDateTime(values.date, values.startTime, zone).toISOString(),
    ends_at: zonedDateTime(values.endDate || values.date, values.endTime, zone).toISOString(),
    all_day: false,
  };
}

/** The form's checks. Empty when the values can be sent. */
export function validateForm(values: EventFormValues): EventFormErrors {
  const errors: EventFormErrors = {};
  const title = values.title.trim();
  if (title.length === 0) errors.title = tr("Enter a title.");
  else if (title.length > TITLE_MAX)
    errors.title = tr("At most {TITLE_MAX} characters.", { TITLE_MAX });
  else if (!singleLine(title)) errors.title = tr("The title must be a single line.");

  if (values.location.trim().length > LOCATION_MAX) {
    errors.location = tr("At most {LOCATION_MAX} characters.", { LOCATION_MAX });
  } else if (!singleLine(values.location))
    errors.location = tr("The location must be a single line.");
  if (values.description.length > DESCRIPTION_MAX) {
    errors.description = tr("At most {DESCRIPTION_MAX} characters.", { DESCRIPTION_MAX });
  }

  if (!isDateString(values.date)) {
    errors.date = tr("Choose a date.");
    return errors;
  }
  const endDate = values.endDate || values.date;
  if (!isDateString(endDate)) {
    errors.endDate = tr("Choose a date.");
    return errors;
  }

  if (values.allDay) {
    if (endDate < values.date) errors.endDate = tr("The last day is before the first.");
    else if (endDate > addDays(values.date, 366)) errors.endDate = tr("At most 366 days.");
    return errors;
  }

  if (!TIME_RE.test(values.startTime)) errors.startTime = tr("Choose a start time.");
  if (!TIME_RE.test(values.endTime)) errors.endTime = tr("Choose an end time.");
  if (errors.startTime || errors.endTime) return errors;

  const { starts_at, ends_at } = timesOf(values);
  const span = new Date(ends_at).getTime() - new Date(starts_at).getTime();
  if (span <= 0) errors.endTime = tr("The end must be after the start.");
  else if (span > 31 * 86_400_000) errors.endDate = tr("At most 31 days.");
  return errors;
}

const orNull = (v: string): string | null => (v.trim() === "" ? null : v.trim());

/** The create input (`createCalendarEvent`). Call after `validateForm` came back empty. */
export function toCreateInput(values: EventFormValues): CalendarEventInput {
  const times = timesOf(values);
  return {
    title: values.title.trim(),
    description_md: values.description.trim() === "" ? null : values.description,
    location: orNull(values.location),
    ...times,
    timezone: timeZone(),
    remind_minutes_before: values.remind === "" ? null : Number(values.remind),
    project_id: values.projectId || null,
    task_id: values.taskId || null,
  };
}

/**
 * The edit patch: only what changed, or `null` when nothing did (no call, no mail). Start, end and
 * all-day travel together when any of them moved, so the server never pairs a new start with an
 * old end of another kind. The reminder is sent only when its choice changed, so a reminder an
 * agent set at an odd lead time survives an edit of the title.
 */
export function toPatch(event: EditableEvent, values: EventFormValues): CalendarEventPatch | null {
  const before = formFromEvent(event);
  const patch: CalendarEventPatch = {};

  if (values.title.trim() !== event.title) patch.title = values.title.trim();
  if (orNull(values.location) !== (event.location ?? null)) {
    patch.location = orNull(values.location);
  }
  const description = values.description.trim() === "" ? null : values.description;
  if (description !== (event.description_md ?? null)) patch.description_md = description;

  const timesMoved =
    values.allDay !== before.allDay ||
    values.date !== before.date ||
    (values.endDate || values.date) !== before.endDate ||
    (!values.allDay &&
      (values.startTime !== before.startTime || values.endTime !== before.endTime));
  if (timesMoved) {
    Object.assign(patch, timesOf(values));
    if (event.timezone !== timeZone()) patch.timezone = timeZone();
  }

  if (values.remind !== before.remind) {
    patch.remind_minutes_before = values.remind === "" ? null : Number(values.remind);
  }
  if ((values.projectId || null) !== (event.project_id ?? null)) {
    patch.project_id = values.projectId || null;
  }
  if ((values.taskId || null) !== (event.task_id ?? null)) patch.task_id = values.taskId || null;

  return Object.keys(patch).length === 0 ? null : patch;
}
