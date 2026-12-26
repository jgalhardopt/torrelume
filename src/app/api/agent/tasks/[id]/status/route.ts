import type { NextResponse } from "next/server";

import { runAgentHandler } from "@/lib/agent-api/route";
import { handleStatus } from "@/lib/agent-api/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

/** `POST /api/agent/tasks/:id/status` — docs/02 §4, scope `agent:act`. */
export async function POST(request: Request, context: Context): Promise<NextResponse> {
  const { id } = await context.params;
  return runAgentHandler("agent.tasks.status", (deps) => handleStatus(deps, request, id), request);
}
