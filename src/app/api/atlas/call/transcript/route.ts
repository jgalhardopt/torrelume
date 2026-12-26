import { withRequestLog } from "@/lib/log";
import { createCallDeps } from "@/lib/voice/deps";
import { guarded } from "@/lib/voice/http";
import { handleTranscript } from "@/lib/voice/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `POST /api/atlas/call/transcript` — docs/02 §11.4. Turns merged by `seq`, then the whole
 * transcript redacted on the server (mail read aloud is stored only as a marker, ADR-0029 A1 (1)).
 */
export const POST = withRequestLog("api.atlas.call.transcript", (request: Request) =>
  guarded(() => handleTranscript(createCallDeps(), request)),
);
