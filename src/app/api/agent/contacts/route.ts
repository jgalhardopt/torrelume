import type { NextResponse } from "next/server";

import { handleSearchContacts } from "@/lib/agent-api/crm";
import { handleCreateContact } from "@/lib/agent-api/crm-contacts";
import { runAgentHandler } from "@/lib/agent-api/route";

/** Node crypto (key hashing) and the service-role client: never the edge runtime. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `GET /api/agent/contacts?q=&limit=` — docs/02 §4 addendum "Contacts", scope `contacts:read`. */
export function GET(request: Request): Promise<NextResponse> {
  return runAgentHandler(
    "agent.contacts.search",
    (deps) => handleSearchContacts(deps, request),
    request,
  );
}

/**
 * `POST /api/agent/contacts` — Atlas adds a person (ADR-0027 A5), scope `contacts:write`.
 * Someone with the same email or phone → 409 `contact_exists` with their id; never a duplicate.
 */
export function POST(request: Request): Promise<NextResponse> {
  return runAgentHandler(
    "agent.contacts.create",
    (deps) => handleCreateContact(deps, request),
    request,
  );
}
