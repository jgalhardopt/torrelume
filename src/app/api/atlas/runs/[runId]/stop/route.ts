import { isAtlasError, stopAtlasRun } from "@/lib/atlas/client";
import {
  atlasErrorFields,
  atlasErrorResponse,
  atlasJson,
  checkAtlasId,
  requireAtlasAdmin,
} from "@/lib/atlas/route-guard";
import { withRequestLog } from "@/lib/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ runId: string }>;
}

/**
 * `POST /api/atlas/runs/{run_id}/stop` — docs/02 §10. Idempotent: a run Hermes no longer knows
 * (already finished) answers `{ ok: true }` too.
 */
export const POST = withRequestLog(
  "api.atlas.run.stop",
  async (request: Request, context: Context) => {
    const gate = await requireAtlasAdmin(request, { write: true });
    if (!gate.ok) return { response: gate.response };

    const run = checkAtlasId((await context.params).runId);
    if (!run.ok) return { response: run.response };

    try {
      await stopAtlasRun(run.id);
    } catch (error) {
      if (isAtlasError(error) && error.kind === "not_found") {
        return { response: atlasJson({ ok: true }), fields: { already_ended: true } };
      }
      return { response: atlasErrorResponse(error), fields: atlasErrorFields(error) };
    }
    return { response: atlasJson({ ok: true }) };
  },
);
