/**
 * Shared plumbing for the `/api/atlas/*` route handlers (docs/02 §10, ADR-0025 D3/D7).
 *
 * `/api/*` is outside the proxy matcher, so every handler gates itself here: session → admin →
 * the 7-day email-OTP mark (the same check the proxy applies to pages; without it a session whose
 * code has expired could still drive an unsandboxed agent). Writes also refuse `Sec-Fetch-Site:
 * cross-site` (the session cookies are `SameSite=Lax` already; this is the belt) and `same-site`
 * (which those cookies do travel with).
 */
import "server-only";

import { NextResponse } from "next/server";
import { z } from "zod";

import { isOtpSessionFresh, OTP_COOKIE_NAME } from "@/lib/supabase/routing";
import { readCappedBody } from "@/lib/security/read-body";
import { getAdminUser, getSessionUser, type SessionUser } from "@/lib/supabase/session";

import { ATLAS_ERROR_MESSAGES, isAtlasId, type AtlasErrorCode } from "./chat-contract";
import { isAtlasError } from "./client";

/** docs/02: bodies capped at 64 KB. */
export const MAX_BODY_BYTES = 64 * 1024;

const NO_STORE = { "cache-control": "no-store" } as const;

const STATUS: Record<AtlasErrorCode, number> = {
  unauthenticated: 401,
  otp_required: 401,
  forbidden: 403,
  validation_failed: 422,
  payload_too_large: 413,
  rate_limited: 429,
  not_found: 404,
  atlas_misconfigured: 502,
  atlas_rejected: 502,
  atlas_offline: 503,
  internal_error: 500,
  run_failed: 502,
  atlas_error: 502,
  timeout: 504,
  stream_ended: 502,
};

/** `{ error: { code, message, details? } }` with the fixed message and `no-store`. */
export function atlasJsonError(
  code: AtlasErrorCode,
  extra: { details?: unknown; headers?: Record<string, string> } = {},
): NextResponse {
  return NextResponse.json(
    {
      error: {
        code,
        message: ATLAS_ERROR_MESSAGES[code],
        ...(extra.details !== undefined ? { details: extra.details } : {}),
      },
    },
    { status: STATUS[code], headers: { ...NO_STORE, ...extra.headers } },
  );
}

/** A JSON success body with `no-store`. */
export function atlasJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/**
 * An `AtlasError` → its response (misconfigured 502, offline 503, not found 404, rejected 502).
 * Anything else is rethrown so `withRequestLog` turns it into a logged 500.
 */
export function atlasErrorResponse(error: unknown): NextResponse {
  if (!isAtlasError(error)) throw error;
  switch (error.kind) {
    case "misconfigured":
      return atlasJsonError("atlas_misconfigured");
    case "offline":
      return atlasJsonError("atlas_offline");
    case "not_found":
      return atlasJsonError("not_found");
    case "rejected":
      return atlasJsonError("atlas_rejected");
  }
}

/** Log fields for an Atlas failure (kind and upstream status only; never a message or key). */
export function atlasErrorFields(error: unknown): Record<string, unknown> {
  return isAtlasError(error)
    ? {
        atlas_error: error.kind,
        ...(error.status !== undefined ? { upstream_status: error.status } : {}),
      }
    : {};
}

function cookieValue(request: Request, name: string): string | undefined {
  const header = request.headers.get("cookie");
  if (header === null) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      const raw = part.slice(eq + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return undefined;
}

export type AtlasGate =
  | { readonly ok: true; readonly user: SessionUser }
  | { readonly ok: false; readonly response: NextResponse };

/**
 * The gate of every `/api/atlas/*` handler. `write: true` (POST/PATCH/DELETE) also refuses a request
 * that a browser sends from another origin, a sibling address of the same site included: the file store
 * has one, and other people put files there. `now` is injectable for tests.
 */
export async function requireAtlasAdmin(
  request: Request,
  options: { readonly write?: boolean; readonly now?: number } = {},
): Promise<AtlasGate> {
  const from = request.headers.get("sec-fetch-site") ?? "none";
  if (options.write === true && from !== "same-origin" && from !== "none") {
    return { ok: false, response: atlasJsonError("forbidden") };
  }

  // One auth round trip on the happy path; the second only to tell 401 from 403.
  const admin = await getAdminUser();
  if (admin === null) {
    const user = await getSessionUser();
    return { ok: false, response: atlasJsonError(user === null ? "unauthenticated" : "forbidden") };
  }

  if (!isOtpSessionFresh(cookieValue(request, OTP_COOKIE_NAME), options.now ?? Date.now())) {
    return { ok: false, response: atlasJsonError("otp_required") };
  }

  return { ok: true, user: admin };
}

/** A route `[id]` / `[runId]` param → the id, or a `422` response. */
export function checkAtlasId(
  value: string | undefined,
):
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly response: NextResponse } {
  return isAtlasId(value)
    ? { ok: true, id: value }
    : {
        ok: false,
        response: atlasJsonError("validation_failed", { details: { id: ["invalid id"] } }),
      };
}

/**
 * Reads a JSON body (≤ 64 KB, `application/json` only) and validates it. Issues are returned as
 * `z.flattenError` output (messages only, never the input).
 */
export async function readAtlasBody<S extends z.ZodType>(
  request: Request,
  schema: S,
): Promise<
  | { readonly ok: true; readonly data: z.output<S> }
  | { readonly ok: false; readonly response: NextResponse }
> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    return {
      ok: false,
      response: atlasJsonError("validation_failed", { details: { body: ["expected JSON"] } }),
    };
  }

  const raw = await readCappedBody(request, MAX_BODY_BYTES);
  if (raw === "too_large") {
    return { ok: false, response: atlasJsonError("payload_too_large") };
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      response: atlasJsonError("validation_failed", { details: { body: ["invalid JSON"] } }),
    };
  }

  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return {
      ok: false,
      response: atlasJsonError("validation_failed", { details: z.flattenError(parsed.error) }),
    };
  }
  return { ok: true, data: parsed.data };
}

/** Largest `?offset=` accepted (a guard against nonsense, far above any real history). */
export const MAX_OFFSET = 100_000;

/** `?offset=N` (integer 0..100000, default 0) → the number, or a `422` response. */
export function readOffset(
  request: Request,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly response: NextResponse } {
  const raw = new URL(request.url).searchParams.get("offset");
  if (raw === null || raw === "") return { ok: true, value: 0 };
  const value = /^\d{1,6}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(value) || value > MAX_OFFSET) {
    return {
      ok: false,
      response: atlasJsonError("validation_failed", { details: { offset: ["invalid offset"] } }),
    };
  }
  return { ok: true, value };
}
