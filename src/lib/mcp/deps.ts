import "server-only";

import {
  cancelEvent,
  createEvent,
  getEvent,
  listEvents,
  updateEvent,
} from "@/lib/calendar/service";
import { createRateLimiter } from "@/lib/ratelimit";
import { createServiceClient } from "@/lib/supabase/service";

import packageJson from "../../../package.json";

import { createMcpGuardState } from "./guard";
import type { McpDeps } from "./server";
import { createSupabaseMcpRpc } from "./supabase-rpc";

/**
 * Production wiring for /api/mcp. The limiter and the guard state (./guard.ts) live at
 * module level so they span requests within one Node process (torrelume runs as one; see
 * src/lib/ratelimit.ts for what that means). The service client is built per request, like the
 * Agent API's.
 */
const limiter = createRateLimiter();
const guard = createMcpGuardState();

export function createMcpDeps(): McpDeps {
  const client = createServiceClient();
  const db = { db: client };
  return {
    rpc: createSupabaseMcpRpc(client),
    // The calendar tools write through the calendar service (it sends the invites).
    calendar: {
      list: (query) => listEvents(query, db),
      get: (id) => getEvent(id, db),
      create: (input, actor, options) => createEvent(input, actor, db, options),
      update: (id, patch, actor) => updateEvent(id, patch, actor, db),
      cancel: (id, actor) => cancelEvent(id, actor, db),
      taskProject: async (taskId) => {
        const { data, error } = await client
          .from("tasks")
          .select("project_id, deleted_at, archived_at")
          .eq("id", taskId)
          .maybeSingle();
        if (error) throw new Error("tasks lookup failed");
        if (!data || data.deleted_at !== null || data.archived_at !== null) return null;
        return data.project_id;
      },
    },
    limiter,
    guard,
    now: () => Date.now(),
    version: packageJson.version,
    // No browser client exists; a future one is added here, explicitly (docs/02 §7).
    allowedOrigins: [],
  };
}
