import { describe, expect, it } from "vitest";
import { isAllowedLoginEmail, normalizeEmail } from "./email-gate";

const ADMIN = "owner@example.com";

describe("normalizeEmail", () => {
  it("trims and lowercases", () => {
    expect(normalizeEmail("  Owner@Example.com  ")).toBe(ADMIN);
  });

  it("rejects non-strings, empty and malformed values", () => {
    expect(normalizeEmail(null)).toBeNull();
    expect(normalizeEmail(42)).toBeNull();
    expect(normalizeEmail("   ")).toBeNull();
    expect(normalizeEmail("not-an-email")).toBeNull();
    expect(normalizeEmail("a@b")).toBeNull();
    expect(normalizeEmail("a b@example.com")).toBeNull();
  });

  it("rejects absurdly long values", () => {
    expect(normalizeEmail(`${"a".repeat(250)}@example.com`)).toBeNull();
  });
});

describe("isAllowedLoginEmail", () => {
  it("accepts the admin address in any casing or padding", () => {
    expect(isAllowedLoginEmail(ADMIN, ADMIN)).toBe(true);
    expect(isAllowedLoginEmail("  OWNER@EXAMPLE.COM ", ADMIN)).toBe(true);
    expect(isAllowedLoginEmail(ADMIN, "  Owner@Example.com ")).toBe(true);
  });

  it("rejects every other address", () => {
    expect(isAllowedLoginEmail("intruder@example.com", ADMIN)).toBe(false);
    expect(isAllowedLoginEmail("owner@example.com.evil.com", ADMIN)).toBe(false);
  });

  it("rejects malformed input", () => {
    expect(isAllowedLoginEmail("", ADMIN)).toBe(false);
    expect(isAllowedLoginEmail(undefined, ADMIN)).toBe(false);
  });

  it("fails closed when ADMIN_EMAIL is missing or empty", () => {
    expect(isAllowedLoginEmail(ADMIN, undefined)).toBe(false);
    expect(isAllowedLoginEmail(ADMIN, "")).toBe(false);
    expect(isAllowedLoginEmail(ADMIN, "   ")).toBe(false);
  });
});
