import type { NextResponse } from "next/server";

import { handleSituation } from "@/lib/agent-api/crm";
import { runAgentHandler } from "@/lib/agent-api/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `GET /api/agent/situation?contact=<uuid>` or `?project=<slug|uuid>` — "ponto da situação": the
 * conversations and open next steps for Atlas to summarise; nothing stored. Scope `contacts:read`.
 */
export function GET(request: Request): Promise<NextResponse> {
  return runAgentHandler("agent.situation", (deps) => handleSituation(deps, request), request);
}
