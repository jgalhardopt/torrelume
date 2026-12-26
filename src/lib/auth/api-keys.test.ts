import { describe, expect, it, vi } from "vitest";

import { errorEnvelopeSchema } from "@/lib/contracts/common";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";

import {
  hasScope,
  requireScope,
  requireWebhookSecret,
  verifyApiKey,
  type ApiKeyRecord,
} from "./api-keys";
import { ApiError } from "./errors";

const RAW_KEY = generateApiKey();

function record(overrides: Partial<ApiKeyRecord> = {}): ApiKeyRecord {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "hermes:dev",
    scopes: ["ingest", "agent:read"],
    revoked_at: null,
    suspended_at: null,
    agent_id: null,
    ...overrides,
  };
}

function lookupFor(row: ApiKeyRecord | null, expectedHash = hashApiKey(RAW_KEY)) {
  return vi.fn(async (hash: string) => (hash === expectedHash ? row : null));
}

describe("verifyApiKey", () => {
  it("resolves the source and known scopes for a valid key", async () => {
    const lookup = lookupFor(record());

    const verified = await verifyApiKey(`Bearer ${RAW_KEY}`, lookup);

    expect(verified.source).toBe("hermes:dev");
    expect(verified.scopes).toEqual(["ingest", "agent:read"]);
    expect(lookup).toHaveBeenCalledWith(hashApiKey(RAW_KEY));
  });

  it("keeps Atlas's contacts scopes and drops scopes it does not know", async () => {
    const lookup = lookupFor(
      record({
        name: "atlas",
        scopes: [
          "agent:read",
          "contacts:read",
          "interactions:write",
          "contacts:write",
          "mail:read",
        ],
      }),
    );
    const verified = await verifyApiKey(`Bearer ${RAW_KEY}`, lookup);
    expect(verified.scopes).toEqual([
      "agent:read",
      "contacts:read",
      "interactions:write",
      "contacts:write",
    ]);
    expect(hasScope(verified, "contacts:read")).toBe(true);
    expect(() =>
      requireScope({ ...verified, scopes: ["agent:read"] }, "interactions:write"),
    ).toThrow(ApiError);
  });

  it("never passes the raw key to the lookup", async () => {
    const lookup = lookupFor(record());
    await verifyApiKey(`Bearer ${RAW_KEY}`, lookup);
    expect(lookup.mock.calls[0]?.[0]).not.toContain(RAW_KEY);
  });

  it("drops scopes that are not in the contract", async () => {
    const lookup = lookupFor(record({ scopes: ["ingest", "root", ""] }));
    const verified = await verifyApiKey(`Bearer ${RAW_KEY}`, lookup);
    expect(verified.scopes).toEqual(["ingest"]);
  });

  it.each([
    ["missing header", undefined],
    ["wrong scheme", `Basic ${RAW_KEY}`],
    ["malformed key", "Bearer gsk_short"],
    ["no prefix", "Bearer 0123456789abcdef0123456789abcdef"],
  ])("rejects %s with 401", async (_label, header) => {
    const lookup = lookupFor(record());
    await expect(verifyApiKey(header, lookup)).rejects.toMatchObject({
      status: 401,
      code: "unauthorized",
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("rejects an unknown key with 401", async () => {
    const lookup = lookupFor(record(), "some-other-hash");
    await expect(verifyApiKey(`Bearer ${RAW_KEY}`, lookup)).rejects.toMatchObject({ status: 401 });
  });

  it("rejects a revoked key with 401", async () => {
    const lookup = lookupFor(record({ revoked_at: "2026-01-01T00:00:00Z" }));
    await expect(verifyApiKey(`Bearer ${RAW_KEY}`, lookup)).rejects.toMatchObject({
      status: 401,
      message: "API key revoked",
    });
  });

  it("rejects a key suspended by the kill switch with 401, like a revoked one", async () => {
    const lookup = lookupFor(record({ suspended_at: "2026-11-10T21:00:00Z" }));
    await expect(verifyApiKey(`Bearer ${RAW_KEY}`, lookup)).rejects.toMatchObject({
      status: 401,
      code: "unauthorized",
      message: "API key suspended (kill switch)",
    });
  });

  it("a revoked key that is also suspended says revoked (the final state)", async () => {
    const lookup = lookupFor(
      record({ revoked_at: "2026-01-01T00:00:00Z", suspended_at: "2026-11-10T21:00:00Z" }),
    );
    await expect(verifyApiKey(`Bearer ${RAW_KEY}`, lookup)).rejects.toMatchObject({
      message: "API key revoked",
    });
  });

  it("rejects a tampered key that shares the prefix", async () => {
    const tampered = `${RAW_KEY.slice(0, -1)}${RAW_KEY.endsWith("A") ? "B" : "A"}`;
    const lookup = lookupFor(record());
    await expect(verifyApiKey(`Bearer ${tampered}`, lookup)).rejects.toMatchObject({ status: 401 });
  });
});

describe("requireScope", () => {
  const verified = {
    id: "k",
    source: "atlas",
    scopes: ["agent:read"] as const,
    agentId: null,
    keyHash: "h",
  };

  it("passes when the scope is granted", () => {
    const key = { ...verified, scopes: [...verified.scopes] };
    expect(requireScope(key, "agent:read")).toBe(key);
    expect(hasScope(key, "agent:read")).toBe(true);
  });

  it("throws 403 with the required and granted scopes", () => {
    const key = { ...verified, scopes: [...verified.scopes] };
    try {
      requireScope(key, "agent:act");
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      const apiError = error as ApiError;
      expect(apiError.status).toBe(403);
      expect(errorEnvelopeSchema.parse(apiError.toEnvelope()).error.details).toEqual({
        required: "agent:act",
        granted: ["agent:read"],
      });
    }
  });
});

describe("requireWebhookSecret", () => {
  it("accepts the exact secret", () => {
    expect(() => requireWebhookSecret("s3cret", "s3cret")).not.toThrow();
  });

  it.each([
    ["tampered", "s3creT"],
    ["truncated", "s3cre"],
    ["empty", ""],
    ["missing", null],
  ])("rejects a %s header with 401", (_label, header) => {
    expect(() => requireWebhookSecret(header, "s3cret")).toThrow(ApiError);
    try {
      requireWebhookSecret(header, "s3cret");
    } catch (error) {
      expect((error as ApiError).status).toBe(401);
    }
  });

  it("fails with 500 when the server secret is unset", () => {
    try {
      requireWebhookSecret("anything", undefined);
      expect.unreachable("should have thrown");
    } catch (error) {
      expect((error as ApiError).status).toBe(500);
    }
  });
});
