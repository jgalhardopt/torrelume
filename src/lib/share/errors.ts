/**
 * Guest-facing errors.
 *
 * The envelope is the frozen one from docs/02 (`{ error: { code, message } }`)
 * and every code below except `gone` is an `ApiError` code. `gone` (410) exists
 * only on the share surface: a revoked or expired link *did* exist, and the
 * guest deserves "this link no longer works" rather than the 401 a machine
 * caller would get. `src/lib/auth/errors.ts` is frozen (docs/02 §1), so the
 * extra code lives here instead of being added to `API_ERROR_STATUS`.
 */
import { toApiError, type ApiErrorCode } from "@/lib/auth/errors";
import type { ErrorEnvelope } from "@/lib/contracts";

export type ShareErrorCode = ApiErrorCode | "gone";

const SHARE_ERROR_STATUS: Record<ShareErrorCode, number> = {
  invalid_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  method_not_allowed: 405,
  conflict: 409,
  gone: 410,
  payload_too_large: 413,
  validation_failed: 422,
  rate_limited: 429,
  internal_error: 500,
  not_implemented: 501,
  // Never thrown here — a guest link has no Hermes bridge — but the map is
  // exhaustive over `ApiErrorCode`, so the ADR-0009 code needs a status.
  hermes_failed: 502,
};

export class ShareError extends Error {
  readonly code: ShareErrorCode;
  readonly status: number;
  readonly details?: unknown;
  /** Set on `rate_limited` so the route can emit `Retry-After`. */
  readonly retryAfterMs?: number;

  constructor(
    code: ShareErrorCode,
    message: string,
    options: { details?: unknown; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.name = "ShareError";
    this.code = code;
    this.status = SHARE_ERROR_STATUS[code];
    if (options.details !== undefined) this.details = options.details;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
  }

  toEnvelope(): ErrorEnvelope {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details === undefined ? {} : { details: this.details }),
      },
    };
  }

  /** 404 — unknown token, unknown task, or a task outside the link's scope. */
  static notFound(message = "Not found"): ShareError {
    return new ShareError("not_found", message);
  }

  /** 410 — the link existed but has been revoked or has expired. */
  static gone(message: string): ShareError {
    return new ShareError("gone", message);
  }

  static forbidden(message: string): ShareError {
    return new ShareError("forbidden", message);
  }

  static rateLimited(retryAfterMs: number): ShareError {
    return new ShareError("rate_limited", "Rate limit exceeded", { retryAfterMs });
  }
}

/** Any throw → a `ShareError`; `ApiError` keeps its code, anything else is a 500. */
export function toShareError(error: unknown): ShareError {
  if (error instanceof ShareError) return error;
  const apiError = toApiError(error);
  return new ShareError(apiError.code, apiError.message, { details: apiError.details });
}
