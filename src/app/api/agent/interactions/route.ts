import type { NextResponse } from "next/server";

import { handleLogInteraction } from "@/lib/agent-api/crm";
import { runAgentHandler } from "@/lib/agent-api/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/agent/interactions` — Atlas logs a call, meeting, message or visit
 * (`source = 'atlas'`, `ai_summary_md` only, ADR-0027 D5), scope `interactions:write`.
 */
export function POST(request: Request): Promise<NextResponse> {
  return runAgentHandler(
    "agent.interactions.create",
    (deps) => handleLogInteraction(deps, request),
    request,
  );
}
