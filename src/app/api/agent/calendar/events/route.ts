import type { NextResponse } from "next/server";

import { handleCreateCalendarEvent, handleListCalendarEvents } from "@/lib/agent-api/calendar";
import { runAgentHandler } from "@/lib/agent-api/route";

/** Node crypto (key hashing), the service-role client and SMTP (Nodemailer): never the edge runtime. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `GET /api/agent/calendar/events?from=&to=&include_cancelled=1` — docs/02 §4 addendum "Calendar", scope `agent:read`. */
export function GET(request: Request): Promise<NextResponse> {
  return runAgentHandler(
    "agent.calendar.list",
    (deps) => handleListCalendarEvents(deps, request),
    request,
  );
}

/** `POST /api/agent/calendar/events` — saves, then mails the invite (ADR-0023), scope `agent:act`. */
export function POST(request: Request): Promise<NextResponse> {
  return runAgentHandler(
    "agent.calendar.create",
    (deps) => handleCreateCalendarEvent(deps, request),
    request,
  );
}
