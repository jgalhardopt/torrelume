import type { NextResponse } from "next/server";

import { handleMailDraftSave } from "@/lib/agent-api/mail-draft";
import { runAgentHandler } from "@/lib/agent-api/route";

/** Node crypto, the service-role client, Vault and IMAP (imapflow): never the edge runtime. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `POST /api/agent/mail/drafts` — `mail_draft_save`, docs/02 §4 addendum "Mail" (ADR-0026 D9, A5). */
export function POST(request: Request): Promise<NextResponse> {
  return runAgentHandler("agent.mail.draft", (deps) => handleMailDraftSave(deps, request), request);
}
