"use server";

/**
 * The `/calendario` page's writes and reads (ADR-0023). The calendar service
 * (`@/lib/calendar/service`) is the one writer of `calendar_events` and the one sender of the
 * invitations; these actions only gate and translate:
 *
 *   1. `getAdminUser()` — the authoritative gate, server-side (ADR-0023 D7: the writes are the owner's);
 *      reading is open to other people, in their own session, so the row rules choose (ADR-0032);
 *   2. Zod on the client input (the service's own schemas, so the two never disagree);
 *   3. the service call, always as `owner` (a client cannot name another author);
 *   4. `revalidatePath('/calendario')`, then the house envelope with a message in the instance's language.
 *
 * A saved event whose mail failed is a success here (`ok: true`): the event exists, and its
 * `invite_status` says `failed` so the page offers "Reenviar". The service's raw database text
 * never reaches the browser; it is logged instead.
 */
import { tr } from "@/i18n/calendar";
import { revalidatePath } from "next/cache";
import type { z } from "zod";

import {
  calendarEventInputSchema,
  calendarEventPatchSchema,
  cancelEvent,
  createEvent,
  listEvents,
  listEventsQuerySchema,
  resendInvite,
  updateEvent,
  type CalendarError,
  type CalendarEvent,
  type CalendarEventInput,
  type CalendarEventPatch,
  type InviteSendResult,
  type ListEventsQuery,
} from "@/lib/calendar/service";
import { uuidSchema } from "@/lib/contracts/common";
import { log } from "@/lib/log";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser, getPerson } from "@/lib/supabase/session";

import type { ActionError, ActionErrorCode } from "./projects";

const UNAUTHORIZED = tr("Admin session required.");
const ACTOR = "owner";
const PATH = "/calendario";

type Failure = { readonly ok: false; readonly error: ActionError };
const fail = (code: ActionErrorCode, message: string): Failure => ({
  ok: false,
  error: { code, message },
});

export type CalendarActionResult =
  | {
      readonly ok: true;
      readonly event: CalendarEvent;
      /** The mail this call sent, or null when nothing was mailed (a torrelume-only edit). */
      readonly invite: InviteSendResult | null;
    }
  | Failure;

export type CalendarListActionResult =
  { readonly ok: true; readonly events: readonly CalendarEvent[] } | Failure;

/** The form's field names, for a zod issue the form did not catch first. */
const FIELD_LABEL: Readonly<Record<string, string>> = {
  title: tr("title"),
  description_md: tr("description"),
  location: tr("location"),
  starts_at: tr("start"),
  ends_at: tr("end"),
  all_day: tr("all day"),
  timezone: tr("time zone"),
  remind_at: tr("reminder"),
  remind_minutes_before: tr("reminder"),
  project_id: tr("project"),
  task_id: tr("task"),
  from: tr("range start"),
  to: tr("range end"),
};

function invalidInput(error: z.ZodError): Failure {
  const issue = error.issues[0];
  const field = issue?.path[0];
  const label = typeof field === "string" ? FIELD_LABEL[field] : undefined;
  return fail(
    "validation_failed",
    label === undefined ? tr("Invalid event data.") : tr("Check the {label} field.", { label }),
  );
}

/** The service's failure as the house envelope, never with the database's own text. */
function fromService(error: CalendarError, op: string): Failure {
  switch (error.code) {
    case "validation_error":
      // The service's own sentences are translated ("The end must be after the start"); zod's are not.
      return fail(
        "validation_failed",
        error.details === undefined ? `${error.message}.` : tr("Invalid event data."),
      );
    case "not_found":
      return fail("not_found", tr("Event not found."));
    case "cancelled":
      return fail("validation_failed", tr("The event was already canceled."));
    case "conflict":
      return fail("internal_error", tr("The event changed in the meantime. Reload and try again."));
    case "db_error":
    default:
      log("error", "calendar.action_failed", { op, code: error.code, error: error.message });
      return fail("internal_error", tr("Could not save the event. Try again."));
  }
}

export async function createCalendarEvent(
  input: CalendarEventInput,
): Promise<CalendarActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = calendarEventInputSchema.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);

  const result = await createEvent(parsed.data, ACTOR);
  if (!result.ok) return fromService(result.error, "create");
  revalidatePath(PATH);
  return { ok: true, event: result.event, invite: result.invite };
}

export async function updateCalendarEvent(input: {
  id: string;
  patch: CalendarEventPatch;
}): Promise<CalendarActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const id = uuidSchema.safeParse(input.id);
  if (!id.success) return fail("validation_failed", tr("Invalid event."));
  const patch = calendarEventPatchSchema.safeParse(input.patch);
  if (!patch.success) return invalidInput(patch.error);

  const result = await updateEvent(id.data, patch.data, ACTOR);
  if (!result.ok) return fromService(result.error, "update");
  revalidatePath(PATH);
  return { ok: true, event: result.event, invite: result.invite };
}

export async function cancelCalendarEvent(eventId: string): Promise<CalendarActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const id = uuidSchema.safeParse(eventId);
  if (!id.success) return fail("validation_failed", tr("Invalid event."));

  const result = await cancelEvent(id.data, ACTOR);
  if (!result.ok) return fromService(result.error, "cancel");
  revalidatePath(PATH);
  return { ok: true, event: result.event, invite: result.invite };
}

/** "Reenviar": the current state mailed again. A failed send is still `ok: true` (see above). */
export async function resendCalendarInvite(eventId: string): Promise<CalendarActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const id = uuidSchema.safeParse(eventId);
  if (!id.success) return fail("validation_failed", tr("Invalid event."));

  const result = await resendInvite(id.data, ACTOR);
  if (!result.ok) return fromService(result.error, "resend");
  revalidatePath(PATH);
  return { ok: true, event: result.event, invite: result.invite };
}

export async function listCalendarEvents(
  query: ListEventsQuery = {},
): Promise<CalendarListActionResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = listEventsQuerySchema.safeParse(query);
  if (!parsed.success) return invalidInput(parsed.error);

  const result = await listEvents(parsed.data, { db: await createClient() });
  if (!result.ok) {
    if (result.error.code === "db_error") {
      log("error", "calendar.action_failed", { op: "list", error: result.error.message });
      return fail("internal_error", tr("Could not load the calendar."));
    }
    return fail("validation_failed", tr("Invalid date range."));
  }
  return { ok: true, events: result.events };
}
