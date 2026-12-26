import { withRequestLog } from "@/lib/log";
import { createCallDeps } from "@/lib/voice/deps";
import { guarded } from "@/lib/voice/http";
import { handleHandoffPoll } from "@/lib/voice/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

/** `GET /api/atlas/call/handoff/{id}` — docs/02 §11.3. The call view polls a hand-off every 2 s. */
export const GET = withRequestLog(
  "api.atlas.call.handoff",
  async (request: Request, context: Context) => {
    const { id } = await context.params;
    return guarded(() => handleHandoffPoll(createCallDeps(), request, id));
  },
);
