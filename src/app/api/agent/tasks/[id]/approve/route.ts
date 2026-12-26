import type { NextResponse } from "next/server";

import { runAgentHandler } from "@/lib/agent-api/route";
import { handleApprove } from "@/lib/agent-api/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

/** `POST /api/agent/tasks/:id/approve` — docs/02 §4, scope `agent:act`. */
export async function POST(request: Request, context: Context): Promise<NextResponse> {
  const { id } = await context.params;
  return runAgentHandler(
    "agent.tasks.approve",
    (deps) => handleApprove(deps, request, id),
    request,
  );
}
