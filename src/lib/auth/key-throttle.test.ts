/** @vitest-environment node */
import { describe, expect, it, vi } from "vitest";

import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";
import { MCP_AUTH_FAILURES_PER_IP } from "@/lib/mcp/guard";

import type { ApiKeyRecord } from "./api-keys";
import { ApiError } from "./errors";
import {
  KEY_INTERRUPTIONS,
  KEY_REQUESTS,
  authenticateKey,
  createKeyThrottle,
} from "./key-throttle";

const KEY = generateApiKey();
const RECORD: ApiKeyRecord = {
  id: "k1",
  name: "n8n",
  scopes: ["ingest"],
  revoked_at: null,
  suspended_at: null,
  agent_id: null,
};

function setup() {
  let at = 1_000_000;
  const throttle = createKeyThrottle(() => at);
  const lookupApiKey = vi.fn((hash: string) => (hash === hashApiKey(KEY) ? RECORD : null));
  const call = (key: string | null, ip = "203.0.113.9") =>
    authenticateKey(
      new Request("http://app.test", {
        headers: {
          "x-forwarded-for": ip,
          ...(key === null ? {} : { authorization: `Bearer ${key}` }),
        },
      }),
      "ingest",
      { lookupApiKey, throttle },
    ).then(
      () => 200,
      (error: ApiError) => error.status,
    );
  return { throttle, lookupApiKey, call, advance: (ms: number) => (at += ms) };
}

describe("the global-key throttle", () => {
  it("limits a key by itself, says how long to wait, and lets it back in", async () => {
    const { call, throttle, advance } = setup();
    for (let i = 0; i < KEY_REQUESTS.limit; i++) expect(await call(KEY)).toBe(200);
    expect(await call(KEY)).toBe(429);
    expect(() => throttle.passed("another", "hash")).not.toThrow();
    try {
      throttle.passed("k1", "hash");
      expect.unreachable();
    } catch (error) {
      expect((error as ApiError).headers()).toEqual({ "retry-after": "60" });
    }
    advance(KEY_REQUESTS.windowMs);
    expect(await call(KEY)).toBe(200);
  });

  it("stops guessed keys before the database, and never the good key behind the same address", async () => {
    const { call, lookupApiKey, advance } = setup();
    expect(await call(KEY)).toBe(200);
    for (let i = 0; i <= MCP_AUTH_FAILURES_PER_IP.limit; i++) {
      await call(generateApiKey());
      advance(100);
    }
    expect(await call(generateApiKey())).toBe(429);
    const lookups = lookupApiKey.mock.calls.length;
    // One instant, a hundred new keys: only the address's few probes reach the database.
    for (let i = 0; i < 100; i++) await call(generateApiKey());
    expect(lookupApiKey.mock.calls.length - lookups).toBeLessThanOrEqual(5);
    expect(await call(KEY)).toBe(200);
  });

  it("charges missing and malformed keys too, and keeps answering 401 until the budget is gone", async () => {
    const { call, lookupApiKey } = setup();
    for (let i = 0; i < MCP_AUTH_FAILURES_PER_IP.limit; i++) {
      expect(await call(i % 2 === 0 ? null : "nope")).toBe(401);
    }
    expect(await call(null)).toBe(429);
    expect(await call(null, "203.0.113.10")).toBe(401);
    expect(lookupApiKey).not.toHaveBeenCalled();
  });

  it("gives interruptions a small budget of their own per key", () => {
    const { throttle, advance } = setup();
    for (let i = 0; i < KEY_INTERRUPTIONS.limit; i++) throttle.interrupt("k1");
    expect(() => throttle.interrupt("k1")).toThrow(ApiError);
    expect(() => throttle.interrupt("k2")).not.toThrow();
    advance(KEY_INTERRUPTIONS.windowMs);
    expect(() => throttle.interrupt("k1")).not.toThrow();
  });
});
