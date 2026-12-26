import type { NextResponse } from "next/server";

import { handleMailAccessRequest, handleMailAccessStatus } from "@/lib/agent-api/mail";
import { runAgentHandler } from "@/lib/agent-api/route";

/** Node crypto (key hashing) and the service-role client: never the edge runtime. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `GET /api/agent/mail/access` — docs/02 §4 addendum "Mail" (ADR-0026), Atlas's mail key only. */
export function GET(request: Request): Promise<NextResponse> {
  return runAgentHandler(
    "agent.mail.access",
    (deps) => handleMailAccessStatus(deps, request),
    request,
  );
}

/** `POST /api/agent/mail/access` — `mail_access_request`: asks the owner for a window; never opens one. */
export function POST(request: Request): Promise<NextResponse> {
  return runAgentHandler(
    "agent.mail.request",
    (deps) => handleMailAccessRequest(deps, request),
    request,
  );
}
