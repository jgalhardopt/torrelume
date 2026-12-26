import { createMcpDeps } from "@/lib/mcp/deps";
import { handleMcpPost, mcpMethodNotAllowed, type McpOutcome } from "@/lib/mcp/server";
import { RPC_ERROR, rpcError } from "@/lib/mcp/protocol";
import { withRequestLog } from "@/lib/log";

import { NextResponse } from "next/server";

/** Node crypto (key hashing), node:net and the service-role client: never the edge runtime. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `/api/mcp` — the torrelume MCP server (ADR-0021 D6, docs/02 §7). Streamable HTTP, stateless:
 * POST only; GET and DELETE answer 405.
 *
 * `withRequestLog` writes the one log line (fields from `McpOutcome.log`, never the key) and turns
 * an unexpected throw into a 500 envelope.
 */
export const POST = withRequestLog("mcp", async (request: Request) => {
  const outcome = await post(request);
  return { response: outcome.response, fields: outcome.log };
});

export const GET = withRequestLog("mcp", async (request: Request) => {
  const outcome = mcpMethodNotAllowed(request);
  return { response: outcome.response, fields: outcome.log };
});

export const DELETE = GET;

async function post(request: Request): Promise<McpOutcome> {
  let deps;
  try {
    deps = createMcpDeps();
  } catch {
    // Missing environment: answer in JSON-RPC, not with a stack trace.
    return {
      response: NextResponse.json(rpcError(null, RPC_ERROR.internalError, "Internal error"), {
        status: 500,
      }),
      log: {
        route: "mcp",
        status: 500,
        rpc_method: null,
        tool: null,
        mandate_id: null,
        agent: null,
        outcome: "rpc_error",
        reason: "deps_unavailable",
        rpc_error: RPC_ERROR.internalError,
        request_id: request.headers.get("x-request-id")?.slice(0, 128) ?? crypto.randomUUID(),
      },
    };
  }
  return handleMcpPost(deps, request);
}
