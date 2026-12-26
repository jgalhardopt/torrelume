/**
 * The four calendar MCP tools (ADR-0023 D5/D7, docs/02 §7 addendum "Calendar tools").
 *
 *   calendar_list    calendar.read    the agenda, [from, to) (default: today → +14 days)
 *   calendar_create  calendar.write   save + METHOD:REQUEST to the owner's address; idempotency_key
 *   calendar_update  calendar.write   edit; an invite-relevant change mails a new REQUEST
 *   calendar_cancel  calendar.write   cancel + METHOD:CANCEL; no approval needed
 *
 * These are the only MCP tools without a security-definer RPC: the calendar service has to send
 * mail, which Postgres cannot. So `run()` does here what an `agent_*` RPC does in the database:
 *
 *   - **Capability**: checked by the route (`callTool`) against the session `agent_mcp_session`
 *     answered for this very request, before `run()` is reached.
 *   - **Mandate boundary**: a `project_id` must be one of the mandate's projects, a `task_id` must
 *     be a live task in one of them (`project_not_in_mandate`, `task_not_in_mandate`). Update and
 *     cancel check the stored event's own links too, so a foreign project's event is untouchable;
 *     an event with no link is open to any calendar.write mandate. calendar_list reads the whole
 *     agenda: calendar.read is "see the owner's agenda", not a per-project grant.
 *   - **Audit**: one `audit_log` row per call, allowed or refused, through `append_audit`. If that
 *     write fails the call fails (`run()` throws → internal_error), never answered unaudited.
 *   - **Idempotency** (calendar_create only; update and cancel are idempotent by nature): the
 *     event id is derived from the mandate and the key, so a retry hits the primary key and replays
 *     the first event (`replayed: true`, no second mail). `agent_receipts` is not used: it belongs
 *     to the RPCs and its action list is closed.
 *
 * The calendar service is injected (`ToolContext.calendar`, bound in `deps.ts`), so this module and
 * the tool catalogue stay free of the service-role client and of SMTP.
 */
import { timeZone } from "@/i18n/config";
import { interpolate } from "@/i18n/core";
import { createHash } from "node:crypto";

import { z } from "zod";

import type {
  CalendarError,
  CalendarGetResult,
  CalendarListResult,
  CalendarResult,
  CreateEventOptions,
  ListEventsQuery,
} from "@/lib/calendar/service";
import type { CalendarEventRow } from "@/lib/calendar/mail";
import {
  actorSlug,
  calendarEventInputSchema,
  calendarEventPatchSchema,
  instant,
  when,
} from "@/lib/calendar/schema";
import { inviteJson } from "@/lib/calendar/wire";
import { idempotencyKeySchema, uuidSchema } from "@/lib/contracts/common";
import type { Json } from "@/lib/db/types";

import type { McpTool, ToolContext } from "./tools";

/** What the tools need from `src/lib/calendar/service.ts` (and one read for the mandate check). */
export interface McpCalendar {
  list(query: ListEventsQuery): Promise<CalendarListResult>;
  get(id: string): Promise<CalendarGetResult>;
  create(input: unknown, actor: string, options: CreateEventOptions): Promise<CalendarResult>;
  update(id: string, patch: unknown, actor: string): Promise<CalendarResult>;
  cancel(id: string, actor: string): Promise<CalendarResult>;
  /** The project of a live (not deleted, not archived) task; null when there is none. */
  taskProject(taskId: string): Promise<string | null>;
}

/* -------------------------------------------------------------------------- */
/* Schemas                                                                    */
/* -------------------------------------------------------------------------- */

const eventIdField = uuidSchema.describe("Event id (from calendar_list or calendar_create).");
const startsField = when.describe(
  "Start. Timed: ISO-8601 with offset (2026-12-10T15:00:00+00:00). All-day: YYYY-MM-DD (first day).",
);
const endsField = when.describe(
  "End. Timed: ISO-8601 with offset, after the start, at most 31 days later. All-day: YYYY-MM-DD, the LAST day (inclusive).",
);
const remindAtField = instant.describe(
  interpolate(
    "When {owner} gets the Telegram reminder (ISO-8601 with offset, not after the start). Or remind_minutes_before.",
  ),
);
const remindMinutesField = z
  .number()
  .int()
  .min(0)
  .max(28 * 24 * 60)
  .describe(
    "Reminder this many minutes before the start (Telegram, via Atlas). Not with remind_at.",
  );

const create = calendarEventInputSchema.shape;
const patch = calendarEventPatchSchema.shape;

export const calendarListInputSchema = z.strictObject({
  from: when
    .optional()
    .describe(
      `Start of the window: ISO-8601 with offset or YYYY-MM-DD (midnight in ${timeZone()}). Default: today.`,
    ),
  to: when
    .optional()
    .describe("End of the window (exclusive). Default: from + 14 days; at most 92 days."),
  include_cancelled: z.boolean().optional().describe("Also list cancelled events."),
});

export const calendarCreateInputSchema = z.strictObject({
  ...create,
  title: create.title.describe(
    interpolate("What {owner} sees in their calendar (≤ 200, one line)."),
  ),
  starts_at: startsField,
  ends_at: endsField,
  all_day: create.all_day.describe("All-day event (dates, not times). Default false."),
  timezone: create.timezone.describe(`IANA zone. Default ${timeZone()}.`),
  remind_at: remindAtField.nullish(),
  remind_minutes_before: remindMinutesField.nullish(),
  idempotency_key: idempotencyKeySchema
    .describe(
      "Optional, 8–128 characters. Retrying with the same key returns the first event (replayed: true) and mails nothing; reusing it for another title or start is refused. Keys are per mandate.",
    )
    .optional(),
});

export const calendarUpdateInputSchema = z
  .strictObject({
    event_id: eventIdField,
    ...patch,
    starts_at: startsField.optional(),
    ends_at: endsField.optional(),
    remind_at: remindAtField.nullish(),
    remind_minutes_before: remindMinutesField.nullish(),
  })
  .refine((value) => Object.keys(value).some((key) => key !== "event_id"), "Nothing to change");

export const calendarCancelInputSchema = z.strictObject({ event_id: eventIdField });

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** A uuid (RFC 9562 version 8, "custom") from the mandate and the caller's key: same pair, same id. */
export function idempotentEventId(mandateId: string, key: string): string {
  const hex = createHash("sha256")
    .update(`torrelume-calendar:${mandateId}:${key}`, "utf8")
    .digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The author the service records: the agent's slug, made safe (`agents.slug` is unconstrained). */
const actorOf = (ctx: ToolContext): string => actorSlug(ctx.session.agentSlug);

function calendarOf(ctx: ToolContext): McpCalendar {
  if (ctx.calendar === undefined) throw new Error("calendar is not wired");
  return ctx.calendar;
}

type Issue = { path: string; message: string };

/** The service's validation answer as the route's `issues[]` (paths and messages, no values). */
function issuesOf(error: CalendarError): Issue[] {
  const details = error.details as
    { formErrors?: string[]; fieldErrors?: Record<string, string[] | undefined> } | undefined;
  if (details === undefined) return [{ path: "", message: error.message }];
  const issues: Issue[] = (details.formErrors ?? []).map((message) => ({ path: "", message }));
  for (const [path, messages] of Object.entries(details.fieldErrors ?? {})) {
    for (const message of messages ?? []) issues.push({ path, message });
  }
  return (issues.length > 0 ? issues : [{ path: "", message: error.message }]).slice(0, 20);
}

interface Refusal {
  ok: false;
  reason: string;
  issues?: Issue[];
}

/** Maps a service failure; `db_error` throws (→ internal_error, audited by the route). */
function refusalOf(error: CalendarError): Refusal {
  switch (error.code) {
    case "validation_error":
      return { ok: false, reason: "invalid_event", issues: issuesOf(error) };
    case "not_found":
      return { ok: false, reason: "event_not_found" };
    case "cancelled":
      return { ok: false, reason: "event_cancelled" };
    case "conflict":
    case "duplicate":
      return { ok: false, reason: "event_conflict" };
    default:
      throw new Error("calendar service failed");
  }
}

async function audit(
  ctx: ToolContext,
  tool: McpTool,
  outcome: "allowed" | "refused",
  detail: { reason?: string; event?: CalendarEventRow | null; metadata?: Record<string, Json> },
): Promise<void> {
  const event = detail.event ?? null;
  await ctx.rpc.audit({
    action: tool.action,
    outcome,
    reason: detail.reason ?? "",
    requestId: ctx.requestId,
    keyPrefix: ctx.session.keyPrefix,
    mandateId: ctx.session.mandateId,
    agentId: ctx.session.agentId,
    projectId: event?.project_id ?? null,
    resource: event === null ? null : `calendar_event:${event.id}`,
    ip: null,
    metadata: { tool: tool.name, ...(detail.metadata ?? {}) },
  });
}

async function refuse(
  ctx: ToolContext,
  tool: McpTool,
  refusal: Refusal,
  event: CalendarEventRow | null = null,
): Promise<Refusal> {
  await audit(ctx, tool, "refused", { reason: refusal.reason, event });
  return refusal;
}

/** project_id / task_id must sit inside the mandate, like every RPC's project check. */
async function boundaryRefusal(
  ctx: ToolContext,
  links: { project_id?: string | null; task_id?: string | null },
): Promise<Refusal | null> {
  const mine = new Set(ctx.session.projects.map((project) => project.id));
  if (links.project_id != null && !mine.has(links.project_id)) {
    return { ok: false, reason: "project_not_in_mandate" };
  }
  if (links.task_id != null) {
    const project = await calendarOf(ctx).taskProject(links.task_id);
    if (project === null || !mine.has(project)) return { ok: false, reason: "task_not_in_mandate" };
  }
  return null;
}

/**
 * The event being edited or cancelled must itself sit inside the mandate: an event linked to a
 * project outside it, or to a task in such a project, is refused with the same reasons as a foreign
 * `project_id` / `task_id` in the input. An event with no link stays editable by any mandate
 * holding calendar.write (Atlas manages the agenda). A task that no longer exists or is archived
 * does not lock its event.
 */
async function existingEvent(
  ctx: ToolContext,
  tool: McpTool,
  id: string,
): Promise<{ ok: true; event: CalendarEventRow } | { ok: false; refusal: Refusal }> {
  const found = await calendarOf(ctx).get(id);
  if (!found.ok) return { ok: false, refusal: await refuse(ctx, tool, refusalOf(found.error)) };
  const event = found.event;
  const mine = new Set(ctx.session.projects.map((project) => project.id));
  let refusal: Refusal | null = null;
  if (event.project_id !== null && !mine.has(event.project_id)) {
    refusal = { ok: false, reason: "project_not_in_mandate" };
  } else if (event.task_id !== null) {
    const project = await calendarOf(ctx).taskProject(event.task_id);
    if (project !== null && !mine.has(project))
      refusal = { ok: false, reason: "task_not_in_mandate" };
  }
  if (refusal !== null) return { ok: false, refusal: await refuse(ctx, tool, refusal, event) };
  return { ok: true, event };
}

async function written(
  ctx: ToolContext,
  tool: McpTool,
  result: CalendarResult,
  extra: Record<string, unknown> = {},
): Promise<unknown> {
  if (!result.ok) return refuse(ctx, tool, refusalOf(result.error));
  const invite = inviteJson(result.invite);
  await audit(ctx, tool, "allowed", {
    event: result.event,
    metadata: { invite: invite === null ? "none" : invite.ok ? "sent" : "failed" },
  });
  return { ok: true, event: result.event, invite, ...extra };
}

/** True when the stored event plausibly came from this create input (same title and start). */
function sameCreate(
  row: CalendarEventRow,
  input: Omit<z.output<typeof calendarCreateInputSchema>, "idempotency_key">,
) {
  if (row.sequence > 0 || row.status !== "scheduled") return true; // edited since: the key is spent on it
  if (row.title !== input.title) return false;
  if (input.all_day || /^\d{4}-\d{2}-\d{2}$/.test(input.starts_at)) return true;
  return new Date(row.starts_at).getTime() === new Date(input.starts_at).getTime();
}

/* -------------------------------------------------------------------------- */
/* Tools                                                                      */
/* -------------------------------------------------------------------------- */

const closedWorld = { openWorldHint: false };

const listTool: McpTool = {
  name: "calendar_list",
  action: "calendar.list",
  capability: "calendar.read",
  description: interpolate(
    "{Owner}'s {app} calendar: events overlapping [from, to), by start (default today → +14 days, at most 92 days). Each event has its invite_status (sent/failed/pending) and remind_at.",
  ),
  input: calendarListInputSchema,
  annotations: {
    title: "List calendar events",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    ...closedWorld,
  },
  run: async (input, ctx) => {
    const value = input as z.output<typeof calendarListInputSchema>;
    const result = await calendarOf(ctx).list({
      ...(value.from === undefined ? {} : { from: value.from }),
      ...(value.to === undefined ? {} : { to: value.to }),
      ...(value.include_cancelled === undefined
        ? {}
        : { includeCancelled: value.include_cancelled }),
    });
    if (!result.ok) return refuse(ctx, listTool, refusalOf(result.error));
    await audit(ctx, listTool, "allowed", { metadata: { count: result.events.length } });
    return { ok: true, events: result.events, count: result.events.length };
  },
};

const createTool: McpTool = {
  name: "calendar_create",
  action: "calendar.create",
  capability: "calendar.write",
  description: interpolate(
    "Put an event in {owner}'s calendar. {app} saves it and emails them a calendar invitation (accepting it adds it to their own calendar). A failed email still saves the event (invite.ok false). Optional Telegram reminder with remind_minutes_before.",
  ),
  input: calendarCreateInputSchema,
  annotations: {
    title: "Create calendar event",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  run: async (input, ctx) => {
    const { idempotency_key: key, ...value } = input as z.output<typeof calendarCreateInputSchema>;
    const outside = await boundaryRefusal(ctx, value);
    if (outside !== null) return refuse(ctx, createTool, outside);
    const calendar = calendarOf(ctx);
    const actor = actorOf(ctx);
    const id = key === undefined ? undefined : idempotentEventId(ctx.session.mandateId, key);
    const result = await calendar.create(value, actor, id === undefined ? {} : { id });
    if (!result.ok && result.error.code === "duplicate" && id !== undefined) {
      const first = await calendar.get(id);
      if (!first.ok) return refuse(ctx, createTool, refusalOf(first.error));
      if (first.event.created_by !== actor || !sameCreate(first.event, value)) {
        return refuse(ctx, createTool, { ok: false, reason: "idempotency_conflict" });
      }
      await audit(ctx, createTool, "allowed", { event: first.event, metadata: { replayed: true } });
      return { ok: true, event: first.event, invite: null, replayed: true };
    }
    return written(ctx, createTool, result, { replayed: false });
  },
};

const updateTool: McpTool = {
  name: "calendar_update",
  action: "calendar.update",
  capability: "calendar.write",
  description: interpolate(
    "Change an event. A change to title, description, location, times, all-day or timezone emails {owner} an updated invitation (the same event in their own calendar). Moving the start moves the reminder with it. null clears description_md, location, remind_at, project_id, task_id.",
  ),
  input: calendarUpdateInputSchema,
  annotations: {
    title: "Update calendar event",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  run: async (input, ctx) => {
    const { event_id: id, ...value } = input as z.output<typeof calendarUpdateInputSchema>;
    const existing = await existingEvent(ctx, updateTool, id);
    if (!existing.ok) return existing.refusal;
    // …and the patch may not move it into a project or task outside the mandate either.
    const outside = await boundaryRefusal(ctx, value);
    if (outside !== null) return refuse(ctx, updateTool, outside);
    return written(ctx, updateTool, await calendarOf(ctx).update(id, value, actorOf(ctx)));
  },
};

const cancelTool: McpTool = {
  name: "calendar_cancel",
  action: "calendar.cancel",
  capability: "calendar.write",
  description: interpolate(
    "Cancel an event: it stays in {app} as cancelled and {owner} is emailed a cancellation that removes it from their own calendar. No approval needed. Cancelling again changes nothing and emails nothing.",
  ),
  input: calendarCancelInputSchema,
  annotations: {
    title: "Cancel calendar event",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  run: async (input, ctx) => {
    const { event_id: id } = input as z.output<typeof calendarCancelInputSchema>;
    const existing = await existingEvent(ctx, cancelTool, id);
    if (!existing.ok) return existing.refusal;
    return written(ctx, cancelTool, await calendarOf(ctx).cancel(id, actorOf(ctx)));
  },
};

export const CALENDAR_TOOLS: readonly McpTool[] = [listTool, createTool, updateTool, cancelTool];
