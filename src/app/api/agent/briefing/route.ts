import type { NextResponse } from "next/server";

import { runAgentHandler } from "@/lib/agent-api/route";
import { handleBriefing } from "@/lib/agent-api/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `GET /api/agent/briefing` — docs/02 §4, scope `agent:read`. Atlas's morning cron. */
export function GET(request: Request): Promise<NextResponse> {
  return runAgentHandler("agent.briefing", (deps) => handleBriefing(deps, request), request);
}
