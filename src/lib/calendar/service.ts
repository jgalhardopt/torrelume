import { tr } from "@/i18n/calendar";
import { timeZone } from "@/i18n/config";
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Database, TablesInsert, TablesUpdate } from "@/lib/db/types";
import { log } from "@/lib/log";
import { createServiceClient } from "@/lib/supabase/service";

import type { ItipMethod } from "./ics";
import { uidDomain } from "./identity";
import { sendInvite, type CalendarEventRow, type InviteSendResult } from "./mail";
import {
  actorSchema,
  calendarEventInputSchema,
  calendarEventPatchSchema,
  listEventsQuerySchema,
  type ListEventsQuery,
} from "./schema";
import { eventOverAt, localDate, zonedMidnight } from "./time";

/**
 * The one writer of `calendar_events` (docs/01 §9.16, ADR-0023). Part 2's server
 * actions (`/calendario`) and part 3's Agent API routes and MCP tools all call these; none of them
 * touches the table or the mailer directly.
 *
 *   createEvent(input, createdBy)  save (sequence 0) → METHOD:REQUEST → record invite_status
 *   updateEvent(id, patch, actor)  invite-relevant change → sequence + 1 → REQUEST; else no mail
 *   cancelEvent(id, actor)         status cancelled, sequence + 1 → METHOD:CANCEL (idempotent)
 *   resendInvite(id, actor)        the current state again, same sequence (the "Reenviar" button)
 *   getEvent(id) / listEvents({ from, to, includeCancelled })
 *   dueReminders() / markReminded(id)   the Telegram reminder cron (ADR-0023 D4, part 3)
 *
 * Rules: always save first and send second, so a failed mail never loses the event
 * (`invite_status = failed`, `invite_error` says why). Expected failures are returned as
 * `{ ok: false, error: { code, message } }`, never thrown. Writes are guarded by the row's
 * `sequence` (optimistic), so two editors cannot both mail sequence n + 1.
 *
 * Service-role client (`createServiceClient`): callers authorise first (admin session, API scope
 * or mandate capability, ADR-0023 D7).
 */

export type CalendarEvent = CalendarEventRow;
export type { InviteSendResult } from "./mail";

const TIMED_MAX_MS = 31 * 24 * 3_600_000;
const ALL_DAY_MAX_DAYS = 366;
const LIST_MAX_DAYS = 92;
const LIST_DEFAULT_DAYS = 14;
const LIST_LIMIT = 500;
/** An all-day event's last day is at most 25 h long (a clock change), so 26 h covers it. */
const ALL_DAY_SLACK_MS = 26 * 3_600_000;
const INVITE_ERROR_MAX = 1000;

/** Fields whose change is mailed out (sequence + 1, REQUEST). Others are torrelume-only. */
export const INVITE_FIELDS = [
  "title",
  "description_md",
  "location",
  "starts_at",
  "ends_at",
  "all_day",
  "timezone",
] as const;

// ---- schemas (pure, in ./schema.ts so the MCP catalogue can use them without this module) ----------

export {
  actorSchema,
  calendarEventInputSchema,
  calendarEventPatchSchema,
  listEventsQuerySchema,
  type CalendarEventInput,
  type CalendarEventPatch,
  type ListEventsQuery,
} from "./schema";

// ---- results -------------------------------------------------------------------------------------

export type CalendarErrorCode =
  | "validation_error"
  | "not_found"
  | "cancelled"
  | "conflict"
  /** createEvent with an explicit `id` that already exists (the MCP idempotency replay). */
  | "duplicate"
  | "db_error";

export interface CalendarError {
  code: CalendarErrorCode;
  message: string;
  /** zod issues for `validation_error`. */
  details?: unknown;
}

export type CalendarResult =
  | { ok: true; event: CalendarEvent; invite: InviteSendResult | null }
  | { ok: false; error: CalendarError };

export type CalendarListResult =
  { ok: true; events: CalendarEvent[] } | { ok: false; error: CalendarError };
export type CalendarGetResult =
  { ok: true; event: CalendarEvent } | { ok: false; error: CalendarError };

export interface CalendarDeps {
  db: SupabaseClient<Database>;
  send: (event: CalendarEvent, method: ItipMethod) => Promise<InviteSendResult>;
  now: () => Date;
}

function resolveDeps(deps: Partial<CalendarDeps> = {}): CalendarDeps {
  const now = deps.now ?? (() => new Date());
  return {
    db: deps.db ?? createServiceClient(),
    send: deps.send ?? ((event, method) => sendInvite(event, method, { now: now() })),
    now,
  };
}

const fail = (
  code: CalendarErrorCode,
  message: string,
  details?: unknown,
): { ok: false; error: CalendarError } => ({
  ok: false,
  error: details === undefined ? { code, message } : { code, message, details },
});

const invalid = (error: z.ZodError) =>
  fail("validation_error", tr("Invalid data"), z.flattenError(error));

// ---- normalisation -------------------------------------------------------------------------------

interface Times {
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  timezone: string;
  remind_at: string | null;
}

const isDateOnly = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/**
 * Resolves start/end/reminder to UTC ISO instants and checks them together (ADR-0023 D6).
 * All-day: each end becomes local midnight of its date in `timezone` (`ends_at` = the LAST day,
 * inclusive). Timed: `YYYY-MM-DD` is refused, end > start, at most 31 days.
 */
function normaliseTimes(
  raw: { starts_at: string; ends_at: string; all_day: boolean; timezone: string },
  remind: { remind_at?: string | null; remind_minutes_before?: number | null },
): { ok: true; times: Times } | { ok: false; message: string } {
  const { all_day, timezone } = raw;
  let start: Date;
  let end: Date;
  if (all_day) {
    const day = (v: string) => (isDateOnly(v) ? v : localDate(new Date(v), timezone));
    start = zonedMidnight(day(raw.starts_at), timezone);
    end = zonedMidnight(day(raw.ends_at), timezone);
    if (end < start) return { ok: false, message: tr("The last day is before the first") };
    if (end.getTime() - start.getTime() > ALL_DAY_MAX_DAYS * 86_400_000) {
      return { ok: false, message: tr("At most {ALL_DAY_MAX_DAYS} days", { ALL_DAY_MAX_DAYS }) };
    }
  } else {
    if (isDateOnly(raw.starts_at) || isDateOnly(raw.ends_at)) {
      return { ok: false, message: tr("A timed event needs a date and time (or all_day)") };
    }
    start = new Date(raw.starts_at);
    end = new Date(raw.ends_at);
    if (!(end > start)) return { ok: false, message: tr("The end must be after the start") };
    if (end.getTime() - start.getTime() > TIMED_MAX_MS)
      return { ok: false, message: tr("At most 31 days") };
  }

  if (remind.remind_at != null && remind.remind_minutes_before != null) {
    return { ok: false, message: tr("remind_at or remind_minutes_before, not both") };
  }
  let remindAt: string | null = null;
  if (remind.remind_minutes_before != null) {
    remindAt = new Date(start.getTime() - remind.remind_minutes_before * 60_000).toISOString();
  } else if (remind.remind_at != null) {
    const r = new Date(remind.remind_at);
    if (r > start) return { ok: false, message: tr("The reminder must be before the start") };
    remindAt = r.toISOString();
  }
  return {
    ok: true,
    times: {
      starts_at: start.toISOString(),
      ends_at: end.toISOString(),
      all_day,
      timezone,
      remind_at: remindAt,
    },
  };
}

const sameInstant = (a: string | null, b: string | null) =>
  a === b || (a !== null && b !== null && new Date(a).getTime() === new Date(b).getTime());

/** Postgres `foreign_key_violation`: the `project_id` or `task_id` names no row. */
const FK_VIOLATION = "23503";
const missingLink = () => fail("validation_error", tr("The given project or task does not exist"));

const emptyToNull = (v: string | null | undefined) => (v == null || v.trim() === "" ? null : v);

// ---- invite bookkeeping --------------------------------------------------------------------------

async function sendAndRecord(
  deps: CalendarDeps,
  event: CalendarEvent,
  method: ItipMethod,
): Promise<{ event: CalendarEvent; invite: InviteSendResult }> {
  let invite: InviteSendResult;
  try {
    invite = await deps.send(event, method);
  } catch (error) {
    // sendInvite never throws; an injected sender might.
    invite = {
      ok: false,
      method,
      error: error instanceof Error ? error.message : tr("unknown error"),
    };
  }
  const patch: TablesUpdate<"calendar_events"> = invite.ok
    ? { invite_status: "sent", invite_error: null, invite_sent_at: deps.now().toISOString() }
    : {
        invite_status: "failed",
        // Whoever has the project's Work reads this row, and a mail server likes to repeat the address.
        invite_error: invite.error
          .replace(/[^\s<>"'(),:;]+@[^\s<>"'(),:;]+/g, "…")
          .slice(0, INVITE_ERROR_MAX),
      };
  // Only the invite fields, and only if nobody bumped the sequence meanwhile (their send wins).
  const { data, error } = await deps.db
    .from("calendar_events")
    .update(patch)
    .eq("id", event.id)
    .eq("sequence", event.sequence)
    .select("*")
    .maybeSingle();
  if (error) {
    log("error", "calendar.record_invite", { event_id: event.id, method, error: error.message });
  }
  return { event: data ?? { ...event, ...patch }, invite };
}

// ---- reads ---------------------------------------------------------------------------------------

export async function getEvent(
  id: string,
  depsIn?: Partial<CalendarDeps>,
): Promise<CalendarGetResult> {
  if (!z.uuid().safeParse(id).success) return fail("not_found", tr("Event not found"));
  const deps = resolveDeps(depsIn);
  const { data, error } = await deps.db
    .from("calendar_events")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) return fail("db_error", error.message);
  if (!data) return fail("not_found", tr("Event not found"));
  return { ok: true, event: data };
}

/**
 * Events overlapping `[from, to)`, by start. Defaults: today 00:00 in the instance's zone → +14 days; at most
 * 92 days. Overlap is `starts_at < to` and the event not over by `from`: a timed event's
 * `ends_at >= from`; an all-day event's `ends_at` is its last day's midnight, so it counts until
 * the next midnight (a `from` of "now" at 15:00 still lists today's all-day events). The query
 * reads `ALL_DAY_SLACK_MS` further back and the exact rule is applied to the rows.
 */
export async function listEvents(
  query: ListEventsQuery = {},
  depsIn?: Partial<CalendarDeps>,
): Promise<CalendarListResult> {
  const parsed = listEventsQuerySchema.safeParse(query);
  if (!parsed.success) return invalid(parsed.error);
  const deps = resolveDeps(depsIn);
  const zone = timeZone();
  const toInstant = (v: string) => (isDateOnly(v) ? zonedMidnight(v, zone) : new Date(v));
  const from = parsed.data.from
    ? toInstant(parsed.data.from)
    : zonedMidnight(localDate(deps.now(), zone), zone);
  const to = parsed.data.to
    ? toInstant(parsed.data.to)
    : new Date(from.getTime() + LIST_DEFAULT_DAYS * 86_400_000);
  if (!(to > from)) return fail("validation_error", tr("`to` must be after `from`"));
  if (to.getTime() - from.getTime() > LIST_MAX_DAYS * 86_400_000) {
    return fail("validation_error", tr("At most {LIST_MAX_DAYS} days", { LIST_MAX_DAYS }));
  }

  let q = deps.db
    .from("calendar_events")
    .select("*")
    .lt("starts_at", to.toISOString())
    .gte("ends_at", new Date(from.getTime() - ALL_DAY_SLACK_MS).toISOString());
  if (!parsed.data.includeCancelled) q = q.eq("status", "scheduled");
  const { data, error } = await q.order("starts_at", { ascending: true }).limit(LIST_LIMIT);
  if (error) return fail("db_error", error.message);
  const events = (data ?? []).filter((event) =>
    event.all_day ? eventOverAt(event) > from : new Date(event.ends_at) >= from,
  );
  return { ok: true, events };
}

// ---- writes --------------------------------------------------------------------------------------

export interface CreateEventOptions {
  /**
   * The row id to use instead of a random one. The MCP tool derives it from the mandate and the
   * caller's idempotency key, so a retry hits the primary key (`duplicate`) instead of inviting twice.
   */
  id?: string;
}

export async function createEvent(
  input: unknown,
  createdBy: string,
  depsIn?: Partial<CalendarDeps>,
  options: CreateEventOptions = {},
): Promise<CalendarResult> {
  const actor = actorSchema.safeParse(createdBy);
  if (!actor.success) return invalid(actor.error);
  const parsed = calendarEventInputSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  const times = normaliseTimes(v, v);
  if (!times.ok) return fail("validation_error", times.message);

  const deps = resolveDeps(depsIn);
  if (options.id !== undefined && !z.uuid().safeParse(options.id).success) {
    return fail("validation_error", tr("Invalid id"));
  }
  const id = options.id ?? crypto.randomUUID();
  const row: TablesInsert<"calendar_events"> = {
    id,
    uid: `${id}@${uidDomain()}`,
    sequence: 0,
    title: v.title,
    description_md: emptyToNull(v.description_md),
    location: emptyToNull(v.location),
    ...times.times,
    status: "scheduled",
    invite_status: "pending",
    project_id: v.project_id ?? null,
    task_id: v.task_id ?? null,
    created_by: actor.data,
  };
  const { data, error } = await deps.db.from("calendar_events").insert(row).select("*").single();
  if (error?.code === "23505") return fail("duplicate", tr("An event with this id already exists"));
  if (error?.code === FK_VIOLATION) return missingLink();
  if (error || !data) return fail("db_error", error?.message ?? tr("Could not save the event"));
  log("info", "calendar.create", { event_id: id, actor: actor.data });

  const sent = await sendAndRecord(deps, data, "REQUEST");
  return { ok: true, event: sent.event, invite: sent.invite };
}

export async function updateEvent(
  id: string,
  patchIn: unknown,
  actor: string,
  depsIn?: Partial<CalendarDeps>,
): Promise<CalendarResult> {
  const who = actorSchema.safeParse(actor);
  if (!who.success) return invalid(who.error);
  const parsed = calendarEventPatchSchema.safeParse(patchIn);
  if (!parsed.success) return invalid(parsed.error);
  const p = parsed.data;

  const deps = resolveDeps(depsIn);
  const current = await getEvent(id, deps);
  if (!current.ok) return current;
  const cur = current.event;
  if (cur.status === "cancelled") return fail("cancelled", tr("The event is canceled"));

  const remindTouched = p.remind_at !== undefined || p.remind_minutes_before !== undefined;
  const allDay = p.all_day ?? cur.all_day;
  // An all-day event is its dates, not its instants: a new zone keeps 10 December on 10 December, so
  // the stored midnights are read as dates in the zone they were written in.
  const kept = (instant: string) =>
    allDay && cur.all_day ? localDate(new Date(instant), cur.timezone) : instant;
  const times = normaliseTimes(
    {
      starts_at: p.starts_at ?? kept(cur.starts_at),
      ends_at: p.ends_at ?? kept(cur.ends_at),
      all_day: allDay,
      timezone: p.timezone ?? cur.timezone,
    },
    remindTouched
      ? { remind_at: p.remind_at, remind_minutes_before: p.remind_minutes_before }
      : { remind_at: null, remind_minutes_before: null },
  );
  if (!times.ok) return fail("validation_error", times.message);
  // Moving the start without naming a reminder moves the reminder by the same amount (ADR-0023 D4),
  // so it keeps its lead time and fires again for the new time (reminded_at is cleared below).
  const startShift = new Date(times.times.starts_at).getTime() - new Date(cur.starts_at).getTime();
  const remindAt = remindTouched
    ? times.times.remind_at
    : cur.remind_at && startShift !== 0
      ? new Date(new Date(cur.remind_at).getTime() + startShift).toISOString()
      : cur.remind_at;

  const next = {
    title: p.title ?? cur.title,
    description_md:
      p.description_md !== undefined ? emptyToNull(p.description_md) : cur.description_md,
    location: p.location !== undefined ? emptyToNull(p.location) : cur.location,
    starts_at: times.times.starts_at,
    ends_at: times.times.ends_at,
    all_day: times.times.all_day,
    timezone: times.times.timezone,
  };
  if (remindAt && new Date(remindAt) > new Date(next.starts_at)) {
    return fail("validation_error", tr("The reminder must be before the start"));
  }
  const changed = INVITE_FIELDS.filter((f) =>
    f === "starts_at" || f === "ends_at" ? !sameInstant(cur[f], next[f]) : cur[f] !== next[f],
  );
  const relevant = changed.length > 0;

  const update: TablesUpdate<"calendar_events"> = {
    ...next,
    remind_at: remindAt,
    project_id: p.project_id !== undefined ? p.project_id : cur.project_id,
    task_id: p.task_id !== undefined ? p.task_id : cur.task_id,
  };
  if (!sameInstant(remindAt, cur.remind_at)) update.reminded_at = null;
  if (relevant) {
    update.sequence = cur.sequence + 1;
    update.invite_status = "pending";
    update.invite_error = null;
  }

  const { data, error } = await deps.db
    .from("calendar_events")
    .update(update)
    .eq("id", cur.id)
    .eq("sequence", cur.sequence)
    .eq("status", "scheduled")
    .select("*")
    .maybeSingle();
  if (error?.code === FK_VIOLATION) return missingLink();
  if (error) return fail("db_error", error.message);
  if (!data) return fail("conflict", tr("The event changed in the meantime; try again"));
  log("info", "calendar.update", {
    event_id: cur.id,
    actor: who.data,
    changed,
    sequence: data.sequence,
  });

  if (!relevant) return { ok: true, event: data, invite: null };
  const sent = await sendAndRecord(deps, data, "REQUEST");
  return { ok: true, event: sent.event, invite: sent.invite };
}

export async function cancelEvent(
  id: string,
  actor: string,
  depsIn?: Partial<CalendarDeps>,
): Promise<CalendarResult> {
  const who = actorSchema.safeParse(actor);
  if (!who.success) return invalid(who.error);
  const deps = resolveDeps(depsIn);
  const current = await getEvent(id, deps);
  if (!current.ok) return current;
  const cur = current.event;
  if (cur.status === "cancelled") return { ok: true, event: cur, invite: null };

  const { data, error } = await deps.db
    .from("calendar_events")
    .update({
      status: "cancelled",
      sequence: cur.sequence + 1,
      invite_status: "pending",
      invite_error: null,
    })
    .eq("id", cur.id)
    .eq("sequence", cur.sequence)
    .eq("status", "scheduled")
    .select("*")
    .maybeSingle();
  if (error) return fail("db_error", error.message);
  if (!data) return fail("conflict", tr("The event changed in the meantime; try again"));
  log("info", "calendar.cancel", { event_id: cur.id, actor: who.data, sequence: data.sequence });

  const sent = await sendAndRecord(deps, data, "CANCEL");
  return { ok: true, event: sent.event, invite: sent.invite };
}

/** Mails the current state again (REQUEST, or CANCEL for a cancelled event), same sequence. */
export async function resendInvite(
  id: string,
  actor: string,
  depsIn?: Partial<CalendarDeps>,
): Promise<CalendarResult> {
  const who = actorSchema.safeParse(actor);
  if (!who.success) return invalid(who.error);
  const deps = resolveDeps(depsIn);
  const current = await getEvent(id, deps);
  if (!current.ok) return current;
  log("info", "calendar.resend", { event_id: id, actor: who.data });
  const method: ItipMethod = current.event.status === "cancelled" ? "CANCEL" : "REQUEST";
  const sent = await sendAndRecord(deps, current.event, method);
  return { ok: true, event: sent.event, invite: sent.invite };
}

// ---- reminders (ADR-0023 D4) ---------------------------------------------------------------------

const REMINDER_BATCH = 50;

/**
 * Scheduled events whose reminder is due and not yet sent: `remind_at <= now`, `reminded_at is
 * null` (the partial index of migration 100), oldest reminder first, at most 50 per run. Ended
 * events are included on purpose: the cron marks them without sending, so they leave the queue
 * instead of starving newer reminders behind the batch limit.
 */
export async function dueReminders(
  now: Date,
  depsIn?: Partial<CalendarDeps>,
): Promise<CalendarListResult> {
  const deps = resolveDeps(depsIn);
  const { data, error } = await deps.db
    .from("calendar_events")
    .select("*")
    .eq("status", "scheduled")
    .is("reminded_at", null)
    .lte("remind_at", now.toISOString())
    .order("remind_at", { ascending: true })
    .limit(REMINDER_BATCH);
  if (error) return fail("db_error", error.message);
  return { ok: true, events: data ?? [] };
}

export type MarkRemindedResult =
  { ok: true; marked: boolean } | { ok: false; error: CalendarError };

/**
 * Stamps `reminded_at`. Idempotent: only a row still unreminded and scheduled is touched, so a
 * second call (or a second cron run) answers `marked: false`. With `remindAt`, also only if the
 * reminder was not moved meanwhile: a moved reminder is a new one (updateEvent clears
 * `reminded_at`) and must still fire.
 */
export async function markReminded(
  id: string,
  options: { remindAt?: string } = {},
  depsIn?: Partial<CalendarDeps>,
): Promise<MarkRemindedResult> {
  if (!z.uuid().safeParse(id).success) return fail("not_found", tr("Event not found"));
  const deps = resolveDeps(depsIn);
  let q = deps.db
    .from("calendar_events")
    .update({ reminded_at: deps.now().toISOString() })
    .eq("id", id)
    .eq("status", "scheduled")
    .is("reminded_at", null);
  if (options.remindAt !== undefined) q = q.eq("remind_at", options.remindAt);
  const { data, error } = await q.select("id");
  if (error) return fail("db_error", error.message);
  return { ok: true, marked: (data ?? []).length > 0 };
}
