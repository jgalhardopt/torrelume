import type { NextResponse } from "next/server";

import { runAgentHandler } from "@/lib/agent-api/route";
import { handleCreateNote } from "@/lib/agent-api/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  /** `:ref` is a project uuid **or** slug — `findProject` resolves both. */
  params: Promise<{ ref: string }>;
}

/** `POST /api/agent/projects/:ref/notes` — docs/02 §4 addendum, scope `agent:act`. */
export async function POST(request: Request, context: Context): Promise<NextResponse> {
  const { ref } = await context.params;
  return runAgentHandler(
    "agent.projects.notes.create",
    (deps) => handleCreateNote(deps, request, ref),
    request,
  );
}
