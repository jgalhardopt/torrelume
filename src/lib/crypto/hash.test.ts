import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { constantTimeEqual, hashApiKey, hashShareToken, sha256Hex } from "./hash";

const PEPPER = "unit-test-pepper";

describe("sha256Hex", () => {
  it("matches node's sha256 and is stable", () => {
    const expected = createHash("sha256").update("abc").digest("hex");
    expect(sha256Hex("abc")).toBe(expected);
    expect(sha256Hex("abc")).toBe(sha256Hex("abc"));
  });
});

describe("hashApiKey", () => {
  it("hashes the raw key with plain sha256 (docs/02 §1.2)", () => {
    const key = "gsk_0123456789abcdef0123456789abcdef";
    expect(hashApiKey(key)).toBe(createHash("sha256").update(key).digest("hex"));
  });

  it("gives a different digest for a different key", () => {
    expect(hashApiKey("gsk_a")).not.toBe(hashApiKey("gsk_b"));
  });
});

describe("hashShareToken", () => {
  it("hashes token || pepper", () => {
    const token = "tok";
    expect(hashShareToken(token, PEPPER)).toBe(
      createHash("sha256").update(`${token}${PEPPER}`).digest("hex"),
    );
  });

  it("changes when the pepper changes", () => {
    expect(hashShareToken("tok", PEPPER)).not.toBe(hashShareToken("tok", "other-pepper"));
  });

  it("refuses an empty pepper", () => {
    expect(() => hashShareToken("tok", "")).toThrow(/pepper is empty/);
  });
});

describe("constantTimeEqual", () => {
  it("accepts identical strings", () => {
    expect(constantTimeEqual("s3cret-value", "s3cret-value")).toBe(true);
  });

  it("rejects a tampered string of the same length", () => {
    expect(constantTimeEqual("s3cret-value", "s3cret-valuf")).toBe(false);
  });

  it("rejects different lengths without throwing", () => {
    expect(constantTimeEqual("short", "considerably-longer")).toBe(false);
  });

  it("rejects empty against non-empty", () => {
    expect(constantTimeEqual("", "x")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
  });
});
