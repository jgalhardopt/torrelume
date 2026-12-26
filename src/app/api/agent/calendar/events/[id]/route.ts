import type { NextResponse } from "next/server";

import { handleCancelCalendarEvent, handlePatchCalendarEvent } from "@/lib/agent-api/calendar";
import { runAgentHandler } from "@/lib/agent-api/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

/** `PATCH /api/agent/calendar/events/:id` — docs/02 §4 addendum "Calendar", scope `agent:act`. */
export async function PATCH(request: Request, context: Context): Promise<NextResponse> {
  const { id } = await context.params;
  return runAgentHandler(
    "agent.calendar.patch",
    (deps) => handlePatchCalendarEvent(deps, request, id),
    request,
  );
}

/** `DELETE /api/agent/calendar/events/:id` — cancels (METHOD:CANCEL), no approval (ADR-0023 D5), scope `agent:act`. */
export async function DELETE(request: Request, context: Context): Promise<NextResponse> {
  const { id } = await context.params;
  return runAgentHandler(
    "agent.calendar.cancel",
    (deps) => handleCancelCalendarEvent(deps, request, id),
    request,
  );
}
