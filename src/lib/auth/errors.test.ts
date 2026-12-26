import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { errorEnvelopeSchema } from "@/lib/contracts/common";

import {
  API_ERROR_STATUS,
  ApiError,
  errorResponse,
  isApiError,
  toApiError,
  validationError,
} from "./errors";

describe("ApiError", () => {
  it("maps every code to the status docs/02 requires", () => {
    expect(API_ERROR_STATUS.unauthorized).toBe(401);
    expect(API_ERROR_STATUS.forbidden).toBe(403);
    expect(API_ERROR_STATUS.validation_failed).toBe(422);
    expect(API_ERROR_STATUS.conflict).toBe(409);
    expect(API_ERROR_STATUS.payload_too_large).toBe(413);
  });

  it("produces the frozen error envelope", () => {
    const envelope = ApiError.forbidden("Scope 'agent:act' required", {
      required: "agent:act",
    }).toEnvelope();

    expect(errorEnvelopeSchema.safeParse(envelope).success).toBe(true);
    expect(envelope).toEqual({
      error: {
        code: "forbidden",
        message: "Scope 'agent:act' required",
        details: { required: "agent:act" },
      },
    });
  });

  it("omits details when there are none", () => {
    expect(ApiError.unauthorized().toEnvelope().error).not.toHaveProperty("details");
  });

  it("is a recognisable Error", () => {
    const error = ApiError.notFound();
    expect(error).toBeInstanceOf(Error);
    expect(isApiError(error)).toBe(true);
    expect(isApiError(new Error("nope"))).toBe(false);
  });
});

describe("validationError", () => {
  it("returns 422 with flattened Zod issues", () => {
    const parsed = z
      .object({ task: z.object({ title: z.string().min(1) }) })
      .safeParse({ task: { title: "" } });

    expect(parsed.success).toBe(false);
    if (parsed.success) return;

    const error = validationError(parsed.error);
    expect(error.status).toBe(422);
    expect(error.code).toBe("validation_failed");
    expect(error.details).toMatchObject({
      fieldErrors: { "task.title": [expect.any(String)] },
    });
  });

  it("buckets root-level issues under '_'", () => {
    const parsed = z.string().safeParse(42);
    if (parsed.success) return;
    expect(validationError(parsed.error).details).toMatchObject({
      fieldErrors: { _: [expect.any(String)] },
    });
  });
});

describe("toApiError", () => {
  it("passes an ApiError through", () => {
    const original = ApiError.conflict("replayed with a different body");
    expect(toApiError(original)).toBe(original);
  });

  it("wraps anything else as 500 with a fixed text; the message goes to the log only", () => {
    const lines: string[] = [];
    vi.spyOn(console, "info").mockImplementation((line: unknown) => void lines.push(String(line)));
    const wrapped = toApiError(new Error('supabase: relation "api_keys" does not exist'));
    expect(wrapped.status).toBe(500);
    expect(wrapped.toEnvelope()).toEqual({
      error: { code: "internal_error", message: "Internal error" },
    });
    expect(lines.join()).toContain("api_keys");
    expect(toApiError("boom").message).toBe("Internal error");
    vi.restoreAllMocks();
  });
});

describe("errorResponse", () => {
  it("serialises an ApiError with its status", async () => {
    const response = errorResponse(ApiError.rateLimited("Slow down", 1_500));

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("2");
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = errorEnvelopeSchema.parse(await response.json());
    expect(body.error.code).toBe("rate_limited");
  });

  it("serialises an unknown throw as 500 internal_error", async () => {
    const response = errorResponse(new TypeError("undefined is not a function"));

    expect(response.status).toBe(500);
    const body = errorEnvelopeSchema.parse(await response.json());
    expect(body.error.code).toBe("internal_error");
  });
});
