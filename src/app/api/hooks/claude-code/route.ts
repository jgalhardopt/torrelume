import { createClaudeHooksDeps } from "@/lib/claude-hooks/deps";
import {
  handleClaudeHooksPost,
  hooksMethodNotAllowed,
  type HookOutcome,
} from "@/lib/claude-hooks/handler";
import { requestIdFrom } from "@/lib/mcp/server";
import { withRequestLog } from "@/lib/log";

import { NextResponse } from "next/server";

/** Node crypto (key hashing) and the service-role client: never the edge runtime. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `/api/hooks/claude-code` — the Claude Code pack's endpoint (ADR-0021 D2b/D6, docs/02 §8):
 * session lifecycle and subscription-window samples from integrations/claude-code/, on a mandate key. POST
 * only.
 */
export const POST = withRequestLog("hooks.claude_code", async (request: Request) => {
  const outcome = await post(request);
  return { response: outcome.response, fields: outcome.log };
});

export const GET = withRequestLog("hooks.claude_code", async (request: Request) => {
  const outcome = hooksMethodNotAllowed(request);
  return { response: outcome.response, fields: outcome.log };
});

export const PUT = GET;
export const DELETE = GET;

async function post(request: Request): Promise<HookOutcome> {
  let deps;
  try {
    deps = createClaudeHooksDeps();
  } catch {
    // Missing environment: a plain 500, never a stack trace or a variable name.
    return {
      response: NextResponse.json(
        { ok: false, reason: "internal_error", message: "Internal error" },
        { status: 500, headers: { "cache-control": "no-store" } },
      ),
      log: {
        route: "hooks.claude_code",
        status: 500,
        hook_event: null,
        mandate_id: null,
        agent: null,
        outcome: "error",
        reason: "deps_unavailable",
        request_id: requestIdFrom(request),
      },
    };
  }
  return handleClaudeHooksPost(deps, request);
}
