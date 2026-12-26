import type { AtlasSessionPage } from "@/lib/atlas/chat-contract";
import { toTorrelumeSessions } from "@/lib/atlas/chat-map";
import { listAtlasSessions } from "@/lib/atlas/client";
import {
  atlasErrorFields,
  atlasErrorResponse,
  atlasJson,
  readOffset,
  requireAtlasAdmin,
} from "@/lib/atlas/route-guard";
import { withRequestLog } from "@/lib/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Upstream rows read per call (docs/02 §10). */
const PAGE = 50;

/**
 * `GET /api/atlas/sessions?offset=N` — docs/02 §10. Reads 50 `api_server` sessions upstream and keeps
 * the `torrelume · ` ones, so a page may be short (even empty) while `has_more` is true; the client
 * asks again with `next_offset` (an upstream offset, not a count of what it has seen).
 */
export const GET = withRequestLog("api.atlas.sessions.list", async (request: Request) => {
  const gate = await requireAtlasAdmin(request);
  if (!gate.ok) return { response: gate.response };

  const offset = readOffset(request);
  if (!offset.ok) return { response: offset.response };

  try {
    const { items, hasMore } = await listAtlasSessions({ limit: PAGE, offset: offset.value });
    const more = hasMore && items.length > 0;
    const page: AtlasSessionPage = {
      sessions: toTorrelumeSessions(items),
      has_more: more,
      next_offset: more ? offset.value + items.length : null,
    };
    return { response: atlasJson(page), fields: { upstream_rows: items.length } };
  } catch (error) {
    return { response: atlasErrorResponse(error), fields: atlasErrorFields(error) };
  }
});
