import { describe, expect, it } from "vitest";
import { tagScale } from "./TagNode";

describe("tagScale", () => {
  it("keeps the 12 px name at 12 px or more on screen while the pill is drawn", () => {
    expect(tagScale(1)).toBe(1);
    expect(tagScale(1.6)).toBe(1);
    for (const zoom of [0.35, 0.42, 0.5, 0.73, 0.99]) {
      expect(12 * zoom * tagScale(zoom)).toBeGreaterThan(11.99);
    }
  });

  it("draws no pill where it would be as large as a cloud", () => {
    expect(tagScale(0.34)).toBe(0);
  });
});
