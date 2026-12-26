import { describe, expect, it } from "vitest";

import { DEFAULT_WINDOW_DAYS, parseWindowDays, windowHref } from "./window";

describe("parseWindowDays", () => {
  it("accepts only the offered windows", () => {
    expect(parseWindowDays("7")).toBe(7);
    expect(parseWindowDays("30")).toBe(30);
    expect(parseWindowDays("90")).toBe(90);
  });

  it("falls back to the default for absent, crafted or non-numeric values", () => {
    expect(parseWindowDays(undefined)).toBe(DEFAULT_WINDOW_DAYS);
    expect(parseWindowDays("")).toBe(DEFAULT_WINDOW_DAYS);
    expect(parseWindowDays("3650")).toBe(DEFAULT_WINDOW_DAYS);
    expect(parseWindowDays("-7")).toBe(DEFAULT_WINDOW_DAYS);
    expect(parseWindowDays("7.5")).toBe(DEFAULT_WINDOW_DAYS);
    expect(parseWindowDays("abc")).toBe(DEFAULT_WINDOW_DAYS);
  });

  it("keeps the default href canonical", () => {
    expect(windowHref(30)).toBe("/analytics");
    expect(windowHref(7)).toBe("/analytics?dias=7");
    expect(windowHref(90)).toBe("/analytics?dias=90");
  });
});
