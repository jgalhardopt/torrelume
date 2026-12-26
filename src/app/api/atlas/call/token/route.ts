import { withRequestLog } from "@/lib/log";
import { createCallDeps } from "@/lib/voice/deps";
import { guarded } from "@/lib/voice/http";
import { handleToken } from "@/lib/voice/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/atlas/call/token` `{ call_id? }` — docs/02 §11.1, ADR-0029 D2 + A2. Mints the Gemini
 * ephemeral token for a new call (or a re-mint for an open one), with the whole setup locked in it.
 */
export const POST = withRequestLog("api.atlas.call.token", (request: Request) =>
  guarded(() => handleToken(createCallDeps(), request)),
);
