import { withRequestLog } from "@/lib/log";
import { createCallDeps } from "@/lib/voice/deps";
import { guarded } from "@/lib/voice/http";
import { handleEnd } from "@/lib/voice/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/atlas/call/end` — docs/02 §11.4. Works as a `sendBeacon`: answers at once; the
 * after-call work (results and the summary to Atlas's Telegram chat) runs detached.
 */
export const POST = withRequestLog("api.atlas.call.end", (request: Request) =>
  guarded(() => handleEnd(createCallDeps(), request)),
);
