import type { NextResponse } from "next/server";

import { runAgentHandler } from "@/lib/agent-api/route";
import { handleListTasks } from "@/lib/agent-api/service";

/** Node crypto (key hashing) and the service-role client: never the edge runtime. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `GET /api/agent/tasks?status=&project=&assignee=&hitl=1&limit=` — docs/02 §4, scope `agent:read`. */
export function GET(request: Request): Promise<NextResponse> {
  return runAgentHandler("agent.tasks.list", (deps) => handleListTasks(deps, request), request);
}
