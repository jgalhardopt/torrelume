import type { NextResponse } from "next/server";

import { handleReadMoney } from "@/lib/agent-api/money";
import { runAgentHandler } from "@/lib/agent-api/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `GET /api/agent/money?project=` — docs/02 §4 addendum "Money" (ADR-0032 D5a), scope `money:read`. */
export async function GET(request: Request): Promise<NextResponse> {
  return runAgentHandler("agent.money.read", (deps) => handleReadMoney(deps, request), request);
}
