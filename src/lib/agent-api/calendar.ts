/**
 * Agent API — calendar (ADR-0023 D7/D8, docs/02 §4 addendum "Calendar").
 *
 *   GET    /api/agent/calendar/events          agent:read  → 200 { events }
 *   POST   /api/agent/calendar/events          agent:act   → 201 { event, invite }
 *   PATCH  /api/agent/calendar/events/:id      agent:act   → 200 { event, invite }
 *   DELETE /api/agent/calendar/events/:id      agent:act   → 200 { event, invite }  (cancel)
 *
 * Same plumbing as every `/api/agent/*` route (`runAgentRoute`: Bearer key, scope, 64 KB cap,
 * `last_used_at`, the error envelope). Global keys only: a mandate key has no scopes and gets 403.
 * The calendar service (`src/lib/calendar/service.ts`) validates and writes; this module only maps
 * its results. The addendum's own codes (`400 validation_error`, `409 cancelled`) are not
 * `ApiError` codes (`src/lib/auth/errors.ts` is frozen), so they are answered as a body here, the
 * way `src/lib/share/errors.ts` adds `gone`. A failed mail is not an HTTP error: the event is
 * saved and `invite.ok = false` says why. `created_by` is the key's name as a slug (`atlas`).
 */
import { interpolate } from "@/i18n/core";
import { ApiError } from "@/lib/auth/errors";
import type { VerifiedApiKey } from "@/lib/auth/api-keys";
import {
  cancelEvent,
  createEvent,
  listEvents,
  updateEvent,
  type CalendarError,
  type CalendarEvent,
  type CalendarResult,
} from "@/lib/calendar/service";
import { actorSlug } from "@/lib/calendar/schema";
import { inviteJson, type InviteJson } from "@/lib/calendar/wire";
import type { ErrorEnvelope } from "@/lib/contracts";
import { log } from "@/lib/log";

import { readBody, runAgentRoute, type AgentDeps, type AgentOutcome, type Handled } from "./http";

export interface CalendarListResponse {
  events: CalendarEvent[];
}

export interface CalendarWriteResponse {
  event: CalendarEvent;
  invite: InviteJson | null;
}

type Body<T> = T | ErrorEnvelope;

const QUERY_KEYS = new Set(["from", "to", "include_cancelled"]);

/** An unencoded `+01:00` arrives as ` 01:00`; put the plus back before the service parses it. */
function restorePlus(value: string): string {
  return value.replace(/ (\d{2}:?\d{2})$/, "+$1");
}

function envelope(code: string, message: string, details?: unknown): ErrorEnvelope {
  return {
    error: details === undefined ? { code, message } : { code, message, details },
  } as ErrorEnvelope;
}

/** The service's failure as status + envelope. Database text never reaches the caller. */
function fromService(route: string, error: CalendarError): Handled<ErrorEnvelope> {
  switch (error.code) {
    case "validation_error":
      return { status: 400, body: envelope("validation_error", error.message, error.details) };
    case "not_found":
      return { status: 404, body: envelope("not_found", error.message) };
    case "cancelled":
      return { status: 409, body: envelope("cancelled", error.message) };
    case "conflict":
    case "duplicate":
      return { status: 409, body: envelope("conflict", error.message) };
    case "db_error":
    default:
      log("error", "agent.calendar.db_error", { route, error: error.message });
      return { status: 500, body: envelope("internal_error", "Internal error") };
  }
}

function written(
  route: string,
  result: CalendarResult,
  okStatus: number,
): Handled<Body<CalendarWriteResponse>> {
  if (!result.ok) return fromService(route, result.error);
  return {
    status: okStatus,
    body: { event: result.event, invite: inviteJson(result.invite) },
    taskId: result.event.task_id,
  };
}

/** JSON body under the 64 KB cap; bad JSON is the house `400 invalid_request`. */
async function jsonBody(request: Request): Promise<unknown> {
  const raw = await readBody(request);
  try {
    return JSON.parse(raw);
  } catch {
    throw ApiError.invalidRequest("Body is not valid JSON");
  }
}

/** The log line carries the addendum's own code too (runAgentRoute only knows thrown ones). */
async function withErrorCode<T>(
  outcome: Promise<AgentOutcome<Body<T>>>,
): Promise<AgentOutcome<Body<T>>> {
  const out = await outcome;
  if (out.status >= 400 && out.log.error === null) {
    const body = out.body as Partial<ErrorEnvelope>;
    out.log.error = body.error?.code ?? "error";
  }
  return out;
}

/** `GET /api/agent/calendar/events?from=&to=&include_cancelled=1` — scope `agent:read`. */
export function handleListCalendarEvents(
  deps: AgentDeps,
  request: Request,
): Promise<AgentOutcome<Body<CalendarListResponse>>> {
  const route = "agent.calendar.list";
  return withErrorCode(
    runAgentRoute<Body<CalendarListResponse>>(
      deps,
      request,
      { route, scope: "agent:read" },
      async () => {
        const params = new URL(request.url).searchParams;
        const unknown = [...params.keys()].filter((k) => !QUERY_KEYS.has(k));
        if (unknown.length > 0) {
          return {
            status: 400,
            body: envelope(
              "validation_error",
              interpolate("Unknown parameter: {value}", { value: unknown[0]!.slice(0, 40) }),
            ),
          };
        }
        const from = params.get("from") || undefined;
        const to = params.get("to") || undefined;
        const flag = params.get("include_cancelled");
        let includeCancelled: boolean | undefined;
        if (flag === "1" || flag === "true") includeCancelled = true;
        else if (flag === "0" || flag === "false" || flag === null || flag === "")
          includeCancelled = undefined;
        else {
          return {
            status: 400,
            body: envelope(
              "validation_error",
              interpolate("include_cancelled: 1, true, 0 or false"),
            ),
          };
        }
        const result = await listEvents(
          {
            ...(from === undefined ? {} : { from: restorePlus(from) }),
            ...(to === undefined ? {} : { to: restorePlus(to) }),
            ...(includeCancelled === undefined ? {} : { includeCancelled }),
          },
          deps.calendar,
        );
        if (!result.ok) return fromService(route, result.error);
        return { status: 200, body: { events: result.events } };
      },
    ),
  );
}

/** `POST /api/agent/calendar/events` — scope `agent:act`. Saves, then mails METHOD:REQUEST. */
export function handleCreateCalendarEvent(
  deps: AgentDeps,
  request: Request,
): Promise<AgentOutcome<Body<CalendarWriteResponse>>> {
  const route = "agent.calendar.create";
  return withErrorCode(
    runAgentRoute<Body<CalendarWriteResponse>>(
      deps,
      request,
      { route, scope: "agent:act" },
      async (key: VerifiedApiKey) => {
        const body = await jsonBody(request);
        return written(route, await createEvent(body, actorSlug(key.source), deps.calendar), 201);
      },
    ),
  );
}

/** `PATCH /api/agent/calendar/events/:id` — scope `agent:act`. */
export function handlePatchCalendarEvent(
  deps: AgentDeps,
  request: Request,
  id: string,
): Promise<AgentOutcome<Body<CalendarWriteResponse>>> {
  const route = "agent.calendar.patch";
  return withErrorCode(
    runAgentRoute<Body<CalendarWriteResponse>>(
      deps,
      request,
      { route, scope: "agent:act" },
      async (key: VerifiedApiKey) => {
        const body = await jsonBody(request);
        return written(
          route,
          await updateEvent(id, body, actorSlug(key.source), deps.calendar),
          200,
        );
      },
    ),
  );
}

/**
 * `DELETE /api/agent/calendar/events/:id` — scope `agent:act`. Cancels (never a row delete) and
 * mails METHOD:CANCEL; no approval needed. A second cancel is 200 with `invite: null`.
 */
export function handleCancelCalendarEvent(
  deps: AgentDeps,
  request: Request,
  id: string,
): Promise<AgentOutcome<Body<CalendarWriteResponse>>> {
  const route = "agent.calendar.cancel";
  return withErrorCode(
    runAgentRoute<Body<CalendarWriteResponse>>(
      deps,
      request,
      { route, scope: "agent:act" },
      async (key: VerifiedApiKey) => {
        return written(route, await cancelEvent(id, actorSlug(key.source), deps.calendar), 200);
      },
    ),
  );
}
