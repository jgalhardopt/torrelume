import type { NextResponse } from "next/server";

import { handleGetContact } from "@/lib/agent-api/crm";
import { handleUpdateContact } from "@/lib/agent-api/crm-contacts";
import { runAgentHandler } from "@/lib/agent-api/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

/** `GET /api/agent/contacts/:id?limit=` — one person and their recent conversations, scope `contacts:read`. */
export async function GET(request: Request, context: Context): Promise<NextResponse> {
  const { id } = await context.params;
  return runAgentHandler(
    "agent.contacts.get",
    (deps) => handleGetContact(deps, request, id),
    request,
  );
}

/**
 * `PATCH /api/agent/contacts/:id` — Atlas edits a person (ADR-0027 A5), scope
 * `contacts:write`: name, job title, organisation, emails/phones added or removed, a note appended.
 * Never delete, archive, tags or projects.
 */
export async function PATCH(request: Request, context: Context): Promise<NextResponse> {
  const { id } = await context.params;
  return runAgentHandler(
    "agent.contacts.update",
    (deps) => handleUpdateContact(deps, request, id),
    request,
  );
}
