import { renameRequestSchema, type AtlasSession } from "@/lib/atlas/chat-contract";
import { torrelumeTitle, stripTorrelumePrefix, toAtlasSession } from "@/lib/atlas/chat-map";
import { deleteAtlasSession, renameAtlasSession } from "@/lib/atlas/client";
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
  params: Promise<{ id: string }>;
}

/**
 * `PATCH /api/atlas/sessions/{id}` `{ title }` — docs/02 §10. The upstream title keeps the
 * `torrelume · ` prefix (so the session stays in the list); the answer shows it without.
 */
export const PATCH = withRequestLog(
  "api.atlas.sessions.rename",
  async (request: Request, context: Context) => {
    const gate = await requireAtlasAdmin(request, { write: true });
    if (!gate.ok) return { response: gate.response };

    const session = checkAtlasId((await context.params).id);
    if (!session.ok) return { response: session.response };

    const body = await readAtlasBody(request, renameRequestSchema);
    if (!body.ok) return { response: body.response };

    try {
      const echoed = await renameAtlasSession(session.id, body.data.title);
      const dto: AtlasSession =
        echoed !== null && echoed.id === session.id
          ? toAtlasSession(echoed)
          : {
              id: session.id,
              title: stripTorrelumePrefix(torrelumeTitle(body.data.title)),
              created_at: null,
              updated_at: null,
              message_count: null,
            };
      return { response: atlasJson({ session: dto }) };
    } catch (error) {
      return { response: atlasErrorResponse(error), fields: atlasErrorFields(error) };
    }
  },
);

/** `DELETE /api/atlas/sessions/{id}` — docs/02 §10. */
export const DELETE = withRequestLog(
  "api.atlas.sessions.delete",
  async (request: Request, context: Context) => {
    const gate = await requireAtlasAdmin(request, { write: true });
    if (!gate.ok) return { response: gate.response };

    const session = checkAtlasId((await context.params).id);
    if (!session.ok) return { response: session.response };

    try {
      await deleteAtlasSession(session.id);
      return { response: atlasJson({ ok: true }) };
    } catch (error) {
      return { response: atlasErrorResponse(error), fields: atlasErrorFields(error) };
    }
  },
);
