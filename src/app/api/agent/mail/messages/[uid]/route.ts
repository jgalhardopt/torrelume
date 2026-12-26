import type { NextResponse } from "next/server";

import { handleMailGet } from "@/lib/agent-api/mail";
import { runAgentHandler } from "@/lib/agent-api/route";

/** Node crypto, the service-role client, Vault and IMAP (imapflow): never the edge runtime. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ uid: string }>;
}

/** `GET /api/agent/mail/messages/:uid?account=…&content=1` — `mail_get`, docs/02 §4 addendum "Mail". */
export async function GET(request: Request, context: Context): Promise<NextResponse> {
  const { uid } = await context.params;
  return runAgentHandler("agent.mail.get", (deps) => handleMailGet(deps, request, uid), request);
}
