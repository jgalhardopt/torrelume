import { describe, expect, it } from "vitest";

import { buildLikePattern, normaliseSearchQuery } from "./query";

describe("normaliseSearchQuery", () => {
  it("trims and rejects empty or single-character queries", () => {
    expect(normaliseSearchQuery("  obra ")).toBe("obra");
    expect(normaliseSearchQuery("a")).toBeNull();
    expect(normaliseSearchQuery("   ")).toBeNull();
    expect(normaliseSearchQuery(null)).toBeNull();
  });

  it("caps the length", () => {
    expect(normaliseSearchQuery("x".repeat(200))).toHaveLength(80);
  });
});

describe("buildLikePattern", () => {
  it("wraps the term in wildcards", () => {
    expect(buildLikePattern("obra")).toBe("%obra%");
  });

  it("escapes LIKE metacharacters so they are literal", () => {
    expect(buildLikePattern("50%")).toBe("%50\\%%");
    expect(buildLikePattern("a_b")).toBe("%a\\_b%");
    expect(buildLikePattern("a\\b")).toBe("%a\\\\b%");
  });

  it("returns null for an unusable query", () => {
    expect(buildLikePattern("a")).toBeNull();
  });
});
