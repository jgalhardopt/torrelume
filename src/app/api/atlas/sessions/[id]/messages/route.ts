import type { AtlasMessagePage } from "@/lib/atlas/chat-contract";
import { toAtlasMessages } from "@/lib/atlas/chat-map";
import { getAtlasMessages } from "@/lib/atlas/client";
import {
  atlasErrorFields,
  atlasErrorResponse,
  atlasJson,
  checkAtlasId,
  readOffset,
  requireAtlasAdmin,
} from "@/lib/atlas/route-guard";
import { withRequestLog } from "@/lib/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Upstream rows read per call (docs/02 §10). */
const PAGE = 200;

interface Context {
  params: Promise<{ id: string }>;
}

/**
 * `GET /api/atlas/sessions/{id}/messages?offset=N` — docs/02 §10. Newest page first (offset counts
 * back from the newest row), each page oldest-first. User and assistant text only; tool and system
 * rows are dropped, so a page may be short while `has_more` is true.
 */
export const GET = withRequestLog(
  "api.atlas.sessions.messages",
  async (request: Request, context: Context) => {
    const gate = await requireAtlasAdmin(request);
    if (!gate.ok) return { response: gate.response };

    const session = checkAtlasId((await context.params).id);
    if (!session.ok) return { response: session.response };

    const offset = readOffset(request);
    if (!offset.ok) return { response: offset.response };

    try {
      const { items, hasMore } = await getAtlasMessages(session.id, {
        limit: PAGE,
        offset: offset.value,
      });
      const more = hasMore && items.length > 0;
      const page: AtlasMessagePage = {
        messages: toAtlasMessages(items),
        has_more: more,
        next_offset: more ? offset.value + items.length : null,
      };
      return { response: atlasJson(page), fields: { upstream_rows: items.length } };
    } catch (error) {
      return { response: atlasErrorResponse(error), fields: atlasErrorFields(error) };
    }
  },
);
