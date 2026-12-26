/**
 * What the `/calendario` page hands its client view, besides the events.
 */
import type { CalendarEvent } from "@/lib/calendar/service";

export type { CalendarEvent };

/** A project the form can link an event to. */
export interface ProjectOption {
  readonly id: string;
  readonly name: string;
}

/** A task an event links to (its title for the row, its project for the deep link). */
export interface TaskRef {
  readonly id: string;
  readonly title: string;
  readonly project_id: string | null;
}
