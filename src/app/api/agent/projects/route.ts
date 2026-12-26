import type { NextResponse } from "next/server";

import { runAgentHandler } from "@/lib/agent-api/route";
import { handleListProjects } from "@/lib/agent-api/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `GET /api/agent/projects` — docs/02 §4 addendum (ADR-0009), scope `agent:read`. */
export async function GET(request: Request): Promise<NextResponse> {
  return runAgentHandler(
    "agent.projects.list",
    (deps) => handleListProjects(deps, request),
    request,
  );
}
