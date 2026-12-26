/**
 * The Server Actions the calendar view calls, as one injectable bundle (the
 * Sentinela pattern): the page passes nothing (the real actions), the tests pass stubs. Every one
 * of them checks `getAdminUser()` on the server; nothing here is a permission.
 */
import {
  cancelCalendarEvent,
  createCalendarEvent,
  resendCalendarInvite,
  updateCalendarEvent,
} from "@/actions/calendar";

export interface CalendarActions {
  readonly create: typeof createCalendarEvent;
  readonly update: typeof updateCalendarEvent;
  readonly cancel: typeof cancelCalendarEvent;
  readonly resend: typeof resendCalendarInvite;
}

export const CALENDAR_ACTIONS: CalendarActions = {
  create: createCalendarEvent,
  update: updateCalendarEvent,
  cancel: cancelCalendarEvent,
  resend: resendCalendarInvite,
};
