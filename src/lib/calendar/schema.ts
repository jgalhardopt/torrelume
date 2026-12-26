/**
 * The calendar's input schemas (docs/02 §4 addendum "Calendar"). Pure: no database, no
 * mailer, so the MCP catalogue (`src/lib/mcp/calendar-tools.ts`) and the server actions share them
 * with `service.ts`, which re-exports them and adds the rules a schema cannot see (times together,
 * the reminder before the start).
 */
import { tr } from "@/i18n/calendar";
import { timeZone } from "@/i18n/config";
import { z } from "zod";

import { isValidTimeZone } from "./time";

export const TITLE_MAX = 200;
export const DESCRIPTION_MAX = 8000;
export const LOCATION_MAX = 300;
export const REMIND_MAX_MINUTES = 28 * 24 * 60;

export const instant = z.iso.datetime({ offset: true });
const dateOnly = z.iso.date();
/** A datetime with offset, or `YYYY-MM-DD` (all-day only; checked after parsing). */
export const when = z.union([instant, dateOnly]);
const singleLine = (s: string) => !/[\u0000-\u001f\u007f]/.test(s);
const title = z.string().trim().min(1).max(TITLE_MAX).refine(singleLine, tr("No line breaks"));
const description = z.string().max(DESCRIPTION_MAX);
const location = z.string().trim().max(LOCATION_MAX).refine(singleLine, tr("No line breaks"));
const timezone = z.string().refine(isValidTimeZone, tr("Unknown time zone"));
const remindMinutes = z.number().int().min(0).max(REMIND_MAX_MINUTES);

/** Create input (strict). snake_case, as the Agent API body (docs/02 §4 addendum "Calendar"). */
export const calendarEventInputSchema = z
  .object({
    title,
    description_md: description.nullish(),
    location: location.nullish(),
    starts_at: when,
    ends_at: when,
    all_day: z.boolean().default(false),
    /** The instance's zone unless the caller names one. */
    timezone: timezone.default(() => timeZone()),
    remind_at: instant.nullish(),
    remind_minutes_before: remindMinutes.nullish(),
    project_id: z.uuid().nullish(),
    task_id: z.uuid().nullish(),
  })
  .strict();
export type CalendarEventInput = z.input<typeof calendarEventInputSchema>;

/** Edit input (strict): any field of the create input, at least one; null clears an optional one. */
export const calendarEventPatchSchema = z
  .object({
    title: title.optional(),
    description_md: description.nullish(),
    location: location.nullish(),
    starts_at: when.optional(),
    ends_at: when.optional(),
    all_day: z.boolean().optional(),
    timezone: timezone.optional(),
    remind_at: instant.nullish(),
    remind_minutes_before: remindMinutes.nullish(),
    project_id: z.uuid().nullish(),
    task_id: z.uuid().nullish(),
  })
  .strict()
  .refine((p) => Object.keys(p).length > 0, tr("Nothing to change"));
export type CalendarEventPatch = z.input<typeof calendarEventPatchSchema>;

/** List query. Dates: ISO datetime with offset, or `YYYY-MM-DD` (midnight in the instance's zone). */
export const listEventsQuerySchema = z
  .object({
    from: when.optional(),
    to: when.optional(),
    includeCancelled: z.boolean().optional(),
  })
  .strict();
export type ListEventsQuery = z.input<typeof listEventsQuerySchema>;

/** `owner` or an agent slug. */
export const actorSchema = z.string().regex(/^[a-z0-9][a-z0-9_:-]{0,63}$/, tr("Invalid author"));

/**
 * A slug `actorSchema` accepts, from a free-text name: `api_keys.name` is whatever the owner typed in
 * Settings (up to 100 characters, any case), while `created_by` is a slug (ADR-0023 D8). `atlas`
 * and `hermes:dev` stay as they are; `Atlas (Telegram)` becomes `atlas-telegram`.
 */
export function actorSlug(name: string): string {
  const slug = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_:-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return slug.length > 0 ? slug : "agent";
}
