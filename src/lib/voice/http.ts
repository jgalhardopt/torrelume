/**
 * The envelope of `/api/atlas/call/*` (docs/02 §11, §11.5): JSON errors with the fixed
 * pt-PT sentence, `Cache-Control: no-store` on every answer, the body reader (JSON only, size cap,
 * schema → `422 validation_failed` with `z.flattenError` details: messages only, never the input),
 * and a per-key in-process lock for the read-modify-write paths (one Node process serves torrelume).
 */
import { NextResponse } from "next/server";
import { z } from "zod";

import { readCappedBody } from "@/lib/security/read-body";

import { CALL_ERROR_MESSAGES, type CallErrorCode } from "./call-contract";

export const NO_STORE = { "cache-control": "no-store" } as const;

const STATUS: Record<CallErrorCode, number> = {
  unauthenticated: 401,
  otp_required: 401,
  forbidden: 403,
  validation_failed: 422,
  payload_too_large: 413,
  not_found: 404,
  call_active: 409,
  call_ended: 409,
  call_limit: 429,
  rate_limited: 429,
  voice_misconfigured: 502,
  voice_rejected: 502,
  voice_offline: 503,
  internal_error: 500,
};

export function callJsonError(
  code: CallErrorCode,
  extra: { details?: unknown; headers?: Record<string, string>; message?: string } = {},
): NextResponse {
  return NextResponse.json(
    {
      error: {
        code,
        message: extra.message ?? CALL_ERROR_MESSAGES[code],
        ...(extra.details !== undefined ? { details: extra.details } : {}),
      },
    },
    { status: STATUS[code], headers: { ...NO_STORE, ...extra.headers } },
  );
}

export function callJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/** Re-stamps a gate response (from `requireAtlasAdmin`) with `no-store`; it already has it. */
export type BodyResult<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly response: NextResponse };

export async function readCallBody<S extends z.ZodType>(
  request: Request,
  schema: S,
  maxBytes: number,
): Promise<BodyResult<z.output<S>>> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    return {
      ok: false,
      response: callJsonError("validation_failed", { details: { body: ["expected JSON"] } }),
    };
  }
  const raw = await readCappedBody(request, maxBytes);
  if (raw === "too_large") {
    return { ok: false, response: callJsonError("payload_too_large") };
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      response: callJsonError("validation_failed", { details: { body: ["invalid JSON"] } }),
    };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return {
      ok: false,
      response: callJsonError("validation_failed", { details: z.flattenError(parsed.error) }),
    };
  }
  return { ok: true, data: parsed.data };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string =>
  typeof value === "string" && UUID_RE.test(value);

/* ----------------------------------------------------------------------------------------------
 * Per-key lock (in process)
 * -------------------------------------------------------------------------------------------- */

const LOCK_KEY = "__torrelumeAtlasCallLocks";
function locks(): Map<string, Promise<unknown>> {
  const g = globalThis as unknown as Record<string, Map<string, Promise<unknown>> | undefined>;
  g[LOCK_KEY] ??= new Map();
  return g[LOCK_KEY]!;
}

/** Runs `fn` after every earlier holder of `key` finished (errors do not block the next one). */
export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const map = locks();
  const previous = map.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => mine);
  map.set(key, chained);
  try {
    await previous.catch(() => undefined);
    return await fn();
  } finally {
    release();
    if (map.get(key) === chained) map.delete(key);
  }
}

/**
 * Wraps a call handler: anything thrown becomes `500 internal_error` with the fixed sentence and
 * `no-store` (never the error's text), logged by its name only.
 */
export async function guarded(
  run: () => Promise<{ response: NextResponse; fields?: Record<string, unknown> }>,
): Promise<{ response: NextResponse; fields?: Record<string, unknown> }> {
  try {
    return await run();
  } catch (error) {
    return {
      response: callJsonError("internal_error"),
      fields: {
        error: "internal_error",
        error_name: error instanceof Error ? error.name : "unknown",
      },
    };
  }
}
