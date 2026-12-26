import "server-only";

import { createMcpGuardState } from "@/lib/mcp/guard";
import { createRateLimiter } from "@/lib/ratelimit";
import { createServiceClient } from "@/lib/supabase/service";

import type { ClaudeHooksDeps } from "./handler";
import { createSupabaseClaudeHooksRpc } from "./supabase-rpc";

/**
 * Production wiring for /api/hooks/claude-code. Its own limiter and guard state, at module
 * level so they span requests within the one Node process (same model as /api/mcp, whose budgets
 * stay separate: a chatty status line never eats an agent's MCP calls). The service client is built
 * per request.
 */
const limiter = createRateLimiter();
const guard = createMcpGuardState();

export function createClaudeHooksDeps(): ClaudeHooksDeps {
  return {
    rpc: createSupabaseClaudeHooksRpc(createServiceClient()),
    limiter,
    guard,
    now: () => Date.now(),
    allowedOrigins: [],
  };
}
