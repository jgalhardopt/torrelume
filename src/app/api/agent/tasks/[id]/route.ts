import type { NextResponse } from "next/server";

import { runAgentHandler } from "@/lib/agent-api/route";
import { handleGetTask, handlePatchTask } from "@/lib/agent-api/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

/** `GET /api/agent/tasks/:id` — docs/02 §4, scope `agent:read`. */
export async function GET(request: Request, context: Context): Promise<NextResponse> {
  const { id } = await context.params;
  return runAgentHandler("agent.tasks.get", (deps) => handleGetTask(deps, request, id), request);
}

/** `PATCH /api/agent/tasks/:id` — docs/02 §4 addendum (ADR-0009), scope `agent:act`. */
export async function PATCH(request: Request, context: Context): Promise<NextResponse> {
  const { id } = await context.params;
  return runAgentHandler(
    "agent.tasks.patch",
    (deps) => handlePatchTask(deps, request, id),
    request,
  );
}
