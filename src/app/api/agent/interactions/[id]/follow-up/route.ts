import type { NextResponse } from "next/server";

import { handleCreateFollowUp } from "@/lib/agent-api/crm";
import { runAgentHandler } from "@/lib/agent-api/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

/** `POST /api/agent/interactions/:id/follow-up` — the agreed follow-up task, linked; scope `interactions:write`. */
export async function POST(request: Request, context: Context): Promise<NextResponse> {
  const { id } = await context.params;
  return runAgentHandler(
    "agent.interactions.follow_up",
    (deps) => handleCreateFollowUp(deps, request, id),
    request,
  );
}
