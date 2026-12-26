import { describe, expect, it } from "vitest";

import {
  API_KEY_PREFIX,
  API_KEY_PREFIX_LENGTH,
  apiKeyPrefix,
  generateApiKey,
  generateShareToken,
  isApiKeyFormat,
  isBase64UrlToken,
  parseBearerToken,
} from "./tokens";

describe("generateApiKey", () => {
  it("produces gsk_ + 32 base64url chars (docs/02 §1.2)", () => {
    const key = generateApiKey();
    expect(key.startsWith(API_KEY_PREFIX)).toBe(true);
    expect(key).toMatch(/^gsk_[A-Za-z0-9_-]{32}$/);
    expect(isApiKeyFormat(key)).toBe(true);
  });

  it("never repeats", () => {
    const keys = new Set(Array.from({ length: 200 }, generateApiKey));
    expect(keys.size).toBe(200);
  });
});

describe("isApiKeyFormat", () => {
  it.each(["gsk_0123456789abcdef0123456789abcdef", "gsk_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"])(
    "accepts %s",
    (key) => {
      expect(isApiKeyFormat(key)).toBe(true);
    },
  );

  it.each([
    "",
    "gsk_",
    "gsk_tooshort",
    "gsk_0123456789abcdef0123456789abcdefX",
    "sk_0123456789abcdef0123456789abcdef",
    "gsk_0123456789abcdef0123456789abcde+",
    "Bearer gsk_0123456789abcdef0123456789abcdef",
  ])("rejects %s", (key) => {
    expect(isApiKeyFormat(key)).toBe(false);
  });
});

describe("apiKeyPrefix", () => {
  it("returns the first 8 chars for api_keys.key_prefix", () => {
    const key = generateApiKey();
    const prefix = apiKeyPrefix(key);
    expect(prefix).toHaveLength(API_KEY_PREFIX_LENGTH);
    expect(key.startsWith(prefix)).toBe(true);
  });
});

describe("generateShareToken", () => {
  it("is a 256-bit base64url token", () => {
    const token = generateShareToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isBase64UrlToken(token)).toBe(true);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
  });

  it("never repeats", () => {
    const tokens = new Set(Array.from({ length: 200 }, generateShareToken));
    expect(tokens.size).toBe(200);
  });

  it("rejects non-base64url candidates", () => {
    expect(isBase64UrlToken("with space")).toBe(false);
    expect(isBase64UrlToken("with/slash")).toBe(false);
    expect(isBase64UrlToken("")).toBe(false);
  });
});

describe("parseBearerToken", () => {
  it("extracts the credential", () => {
    expect(parseBearerToken("Bearer gsk_abc")).toBe("gsk_abc");
    expect(parseBearerToken("  Bearer   gsk_abc  ")).toBe("gsk_abc");
  });

  it("matches the scheme case-insensitively (RFC 7235)", () => {
    expect(parseBearerToken("bearer gsk_abc")).toBe("gsk_abc");
  });

  it.each([null, undefined, "", "gsk_abc", "Basic gsk_abc", "Bearer "])(
    "returns null for %s",
    (header) => {
      expect(parseBearerToken(header)).toBeNull();
    },
  );
});
