import { approvalRequestSchema } from "@/lib/atlas/chat-contract";
import { answerAtlasApproval } from "@/lib/atlas/client";
import {
  atlasErrorFields,
  atlasErrorResponse,
  atlasJson,
  checkAtlasId,
  readAtlasBody,
  requireAtlasAdmin,
} from "@/lib/atlas/route-guard";
import { withRequestLog } from "@/lib/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ runId: string }>;
}

/**
 * `POST /api/atlas/runs/{run_id}/approval` `{ choice: "once" | "deny", request_id? }` — docs/02 §10,
 * ADR-0025 D5. `session` and `always` are refused with 422 (never offered on the web).
 */
export const POST = withRequestLog(
  "api.atlas.run.approval",
  async (request: Request, context: Context) => {
    const gate = await requireAtlasAdmin(request, { write: true });
    if (!gate.ok) return { response: gate.response };

    const run = checkAtlasId((await context.params).runId);
    if (!run.ok) return { response: run.response };

    const body = await readAtlasBody(request, approvalRequestSchema);
    if (!body.ok) return { response: body.response };

    try {
      await answerAtlasApproval(run.id, body.data);
    } catch (error) {
      return { response: atlasErrorResponse(error), fields: atlasErrorFields(error) };
    }
    return { response: atlasJson({ ok: true }), fields: { choice: body.data.choice } };
  },
);
