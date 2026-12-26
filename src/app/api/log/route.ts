import { NextResponse } from "next/server";
import { z } from "zod";

import { log } from "@/lib/log";
import { rateLimit } from "@/lib/ratelimit";
import { clientIp, ipBucket } from "@/lib/security/client-ip";
import { readCappedBody } from "@/lib/security/read-body";
import { siteUrl } from "@/lib/supabase/env";
import { getAdminUser } from "@/lib/supabase/session";

/**
 * The browser's error sink.
 *
 * `src/lib/log.ts` already gives every route handler one structured line; this route gives the
 * *client* the same stream: the error boundaries and a global `error`/`unhandledrejection`
 * listener POST here, and the line lands in the same stdout journal the host captures.
 *
 * It is unauthenticated on purpose (a crash can happen before/around a session), so anyone who
 * writes the `Origin` header themselves can post here. Three cheap guards bound that: a 16 KB body
 * cap, a limit per address and a limit for everyone together. And what they write stays in the log:
 * only a report from the owner's own session is an `error` line, which `log()` forwards to the
 * alert webhook; every other one is a `warn`, so a stranger's text never reaches the owner's phone.
 * Nothing is reflected back; the caller always gets an empty response.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 16_384;
const CLIENT_LOG_LIMIT = { limit: 30, windowMs: 60_000 } as const;
/** Everyone together: many addresses must not fill the journal either. */
const GLOBAL_LOG_LIMIT = { limit: 300, windowMs: 60_000 } as const;

const payloadSchema = z.object({
  level: z.enum(["error", "warn"]).default("error"),
  event: z.string().min(1).max(120),
  message: z.string().max(2_000).default(""),
  stack: z.string().max(8_000).optional(),
  url: z.string().max(2_000).optional(),
  route: z.string().max(200).optional(),
  userAgent: z.string().max(500).optional(),
});

/** The owner's own browser. Any doubt (no session, Supabase down) is a no. */
async function isOwner(): Promise<boolean> {
  try {
    return (await getAdminUser()) !== null;
  } catch {
    return false;
  }
}

/** True only when the request's origin is the configured site. Fails closed if env is missing. */
function sameOrigin(candidate: string | null): boolean {
  if (candidate === null) return false;
  try {
    return new URL(candidate).origin === new URL(siteUrl()).origin;
  } catch {
    return false;
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!sameOrigin(request.headers.get("origin") ?? request.headers.get("referer"))) {
    return new NextResponse(null, { status: 403 });
  }

  const ip = clientIp(request);
  if (
    !rateLimit(`clientlog:${ipBucket(ip)}`, CLIENT_LOG_LIMIT).ok ||
    !rateLimit("clientlog:all", GLOBAL_LOG_LIMIT).ok
  ) {
    return new NextResponse(null, { status: 429 });
  }

  const raw = await readCappedBody(request, MAX_BYTES);
  if (raw === "too_large") return new NextResponse(null, { status: 413 });
  if (raw === "unreadable") return new NextResponse(null, { status: 422 });

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return new NextResponse(null, { status: 422 });
  }

  const parsed = payloadSchema.safeParse(json);
  if (!parsed.success) return new NextResponse(null, { status: 422 });

  const { event, message, stack, url, route, userAgent } = parsed.data;
  const level = parsed.data.level === "error" && (await isOwner()) ? "error" : "warn";
  log(level, "client.error", {
    ip: ip ?? "unknown",
    // Not `event`: the log line's own `event` is the route name and must not be overwritten.
    client_event: event,
    message,
    ...(stack === undefined ? {} : { stack }),
    ...(url === undefined ? {} : { url }),
    ...(route === undefined ? {} : { route }),
    ...(userAgent === undefined ? {} : { user_agent: userAgent }),
  });

  return new NextResponse(null, { status: 204 });
}
