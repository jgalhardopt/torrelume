import { NextResponse } from "next/server";

import { chatRequestSchema, type AtlasChatEvent } from "@/lib/atlas/chat-contract";
import { stripTorrelumePrefix } from "@/lib/atlas/chat-map";
import { proxyChatStream } from "@/lib/atlas/chat-stream";
import {
  createAtlasSession,
  deleteAtlasSession,
  openAtlasChatStream,
  readAtlasConfig,
  stopAtlasRun,
  type AtlasConfig,
} from "@/lib/atlas/client";
import {
  atlasErrorFields,
  atlasErrorResponse,
  atlasJsonError,
  readAtlasBody,
  requireAtlasAdmin,
} from "@/lib/atlas/route-guard";
import { SSE_HEADERS } from "@/lib/atlas/sse";
import { formatDateTime } from "@/lib/format/datetime";
import { log, withRequestLog } from "@/lib/log";
import { rateLimit, retryAfterSeconds } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** docs/02 §10: 10 messages per minute per admin. */
const CHAT_LIMIT = { limit: 10, windowMs: 60_000 } as const;

/**
 * `POST /api/atlas/chat` — docs/02 §10, ADR-0025.
 *
 * Gate → rate limit → body → (create a `torrelume · …` session) → open the Hermes session stream and
 * wait for its headers, so upstream 401 / offline are still real HTTP statuses (502 / 503). From
 * then on the reply is SSE, and failures arrive as an `error` event (see `proxyChatStream`).
 */
export const POST = withRequestLog("api.atlas.chat", async (request: Request) => {
  const gate = await requireAtlasAdmin(request, { write: true });
  if (!gate.ok) return { response: gate.response };

  const limited = rateLimit(`atlas-chat:${gate.user.id}`, CHAT_LIMIT);
  if (!limited.ok) {
    return {
      response: atlasJsonError("rate_limited", {
        headers: { "retry-after": String(retryAfterSeconds(limited.retryAfterMs)) },
      }),
    };
  }

  const body = await readAtlasBody(request, chatRequestSchema);
  if (!body.ok) return { response: body.response };

  let config: AtlasConfig;
  let sessionId: string;
  let created = false;
  let title: string | null = null;
  const upstream = new AbortController();
  let stream: ReadableStream<Uint8Array>;

  try {
    config = readAtlasConfig();
    if (body.data.session_id === undefined) {
      const session = await createAtlasSession(formatDateTime(new Date()), { config });
      sessionId = session.id;
      created = true;
      title = stripTorrelumePrefix(session.title ?? "").trim() || null;
    } else {
      sessionId = body.data.session_id;
    }
    // Gone already (Stop or a closed tab while the session was created): start no run at all, and
    // take back the session this request just made (it is empty; the browser never saw its id).
    if (request.signal.aborted) {
      let emptyDeleted = false;
      if (created) {
        try {
          await deleteAtlasSession(sessionId, { config });
          emptyDeleted = true;
        } catch {
          // Best effort: the 499 stands either way.
        }
      }
      return {
        response: new NextResponse(null, { status: 499 }),
        fields: { client_gone: true, ...(created ? { empty_session_deleted: emptyDeleted } : {}) },
      };
    }
    stream = await openAtlasChatStream(
      sessionId,
      body.data.message,
      { signal: upstream.signal },
      { config },
    );
  } catch (error) {
    return { response: atlasErrorResponse(error), fields: atlasErrorFields(error) };
  }

  const session: AtlasChatEvent = { type: "session", id: sessionId, title, created };
  const out = proxyChatStream({
    upstream: stream,
    abortUpstream: () => upstream.abort(),
    clientSignal: request.signal,
    timeoutMs: config.chatTimeoutMs,
    stopRun: (runId) => stopAtlasRun(runId, { config }),
    initial: [session],
    onLog: (event, fields) => log("info", event, { route: "api.atlas.chat", ...fields }),
  });

  return {
    response: new NextResponse(out, { status: 200, headers: SSE_HEADERS }),
    fields: { session_created: created },
  };
});
