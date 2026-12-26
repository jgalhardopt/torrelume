/**
 * The one error shape every torrelume handler returns (docs/02 header):
 * `{ "error": { "code": string, "message": string, "details"?: any } }`
 */
import type { z } from "zod";

import type { ErrorEnvelope } from "@/lib/contracts/common";
import { log } from "@/lib/log";
import { retryAfterSeconds } from "@/lib/ratelimit";

export const API_ERROR_STATUS = {
  invalid_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  method_not_allowed: 405,
  conflict: 409,
  payload_too_large: 413,
  validation_failed: 422,
  rate_limited: 429,
  internal_error: 500,
  not_implemented: 501,
  /** 502 — an upstream we proxy to (Hermes) refused the call. ADR-0009, docs/02 §4 addendum. */
  hermes_failed: 502,
} as const;

export type ApiErrorCode = keyof typeof API_ERROR_STATUS;

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly details?: unknown;
  /** 429 only: how long to wait, for `Retry-After`. */
  readonly retryAfterMs?: number;

  constructor(code: ApiErrorCode, message: string, details?: unknown, retryAfterMs?: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = API_ERROR_STATUS[code];
    if (details !== undefined) this.details = details;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }

  /** `Retry-After` when the caller has to wait, else nothing. */
  headers(): Record<string, string> {
    return this.retryAfterMs === undefined
      ? {}
      : { "retry-after": String(retryAfterSeconds(this.retryAfterMs)) };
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

  /** 400 — well-formed JSON, incoherent request (e.g. no target reference). */
  static invalidRequest(message: string, details?: unknown): ApiError {
    return new ApiError("invalid_request", message, details);
  }

  /** 401 — missing or invalid credentials. */
  static unauthorized(message = "Missing or invalid credentials"): ApiError {
    return new ApiError("unauthorized", message);
  }

  /** 403 — authenticated but missing the required scope. */
  static forbidden(message = "Missing required scope", details?: unknown) {
    return new ApiError("forbidden", message, details);
  }

  static notFound(message = "Not found"): ApiError {
    return new ApiError("not_found", message);
  }

  /** 409 — idempotency replay with a different body. */
  static conflict(message: string, details?: unknown): ApiError {
    return new ApiError("conflict", message, details);
  }

  /** 413 — body over `MAX_BODY_BYTES`. */
  static payloadTooLarge(message = "Request body too large"): ApiError {
    return new ApiError("payload_too_large", message);
  }

  /** 422 — Zod failure; `details` carries the flattened issues. */
  static validationFailed(details: unknown, message = "Validation failed") {
    return new ApiError("validation_failed", message, details);
  }

  static rateLimited(message = "Rate limit exceeded", retryAfterMs?: number): ApiError {
    return new ApiError("rate_limited", message, undefined, retryAfterMs);
  }

  static internal(message = "Internal error"): ApiError {
    return new ApiError("internal_error", message);
  }

  static notImplemented(message = "Not implemented"): ApiError {
    return new ApiError("not_implemented", message);
  }

  /**
   * 502 — the Hermes bridge rejected or could not be reached (docs/02 §4
   * addendum). Distinct from `internal_error`: torrelume did its part, the task row
   * is intact and the caller may retry once the Hermes host is back.
   */
  static hermesFailed(message: string, details?: unknown): ApiError {
    return new ApiError("hermes_failed", message, details);
  }
}

/** 422 from a Zod failure, with the flattened issues as `details`. */
export function validationError(error: z.ZodError): ApiError {
  const flattened = error.issues.reduce<Record<string, string[]>>((acc, issue) => {
    const key = issue.path.length === 0 ? "_" : issue.path.join(".");
    const bucket = acc[key];
    if (bucket) bucket.push(issue.message);
    else acc[key] = [issue.message];
    return acc;
  }, {});
  return ApiError.validationFailed({ fieldErrors: flattened });
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/**
 * Any thrown value → an `ApiError`. An unknown throw becomes a 500 with a fixed text: its own
 * message (a database error, a provider's reply) can quote data and goes to the log only.
 */
export function toApiError(error: unknown): ApiError {
  if (isApiError(error)) return error;
  log("warn", "api.unexpected_error", {
    message: error instanceof Error ? error.message : typeof error,
  });
  return ApiError.internal();
}

/** The JSON `Response` a route handler returns for an error. */
export function errorResponse(error: unknown): Response {
  const apiError = toApiError(error);
  return Response.json(apiError.toEnvelope(), {
    status: apiError.status,
    headers: apiError.headers(),
  });
}
