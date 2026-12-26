import { withRequestLog } from "@/lib/log";
import { createCallDeps } from "@/lib/voice/deps";
import { guarded } from "@/lib/voice/http";
import { handleTool } from "@/lib/voice/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/atlas/call/tool` — docs/02 §11.2–11.3, ADR-0029 D4. One tool call relayed by the call
 * view: validated, gated (read-back, one-use confirm id, the route's own classification of the owner's
 * turn), run as `atlas` (or as the owner for decisions), audited. Every tool outcome is a 200.
 */
export const POST = withRequestLog("api.atlas.call.tool", (request: Request) =>
  guarded(() => handleTool(createCallDeps(), request)),
);
