import type { NextResponse } from "next/server";

import { handleMailSearch } from "@/lib/agent-api/mail";
import { runAgentHandler } from "@/lib/agent-api/route";

/** Node crypto, the service-role client, Vault and IMAP (imapflow): never the edge runtime. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `GET /api/agent/mail/messages?account=…` — `mail_search`, docs/02 §4 addendum "Mail" (ADR-0026). */
export function GET(request: Request): Promise<NextResponse> {
  return runAgentHandler("agent.mail.search", (deps) => handleMailSearch(deps, request), request);
}
