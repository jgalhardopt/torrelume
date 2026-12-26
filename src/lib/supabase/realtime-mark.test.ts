import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_MARK_COOKIE, currentLiveMark, markDelivery, parseLiveMark } from "./realtime-mark";

const clear = () => {
  document.cookie = `${LIVE_MARK_COOKIE}=; max-age=0; path=/`;
};

beforeEach(clear);
afterEach(() => {
  vi.restoreAllMocks();
  clear();
});

describe("parseLiveMark", () => {
  it("reads a positive integer and nothing else", () => {
    expect(parseLiveMark("1731600000000")).toBe(1731600000000);
    for (const value of [undefined, null, "", "0", "-1", "1.5", "12a", " 12", "99999999999999999"]) {
      expect(parseLiveMark(value)).toBeNull();
    }
  });
});

describe("markDelivery", () => {
  it("writes the mark it returns, so a later request carries it", () => {
    const mark = markDelivery();
    expect(mark).not.toBeNull();
    expect(currentLiveMark()).toBe(mark);
  });

  it("only grows, even when the clock stands still or goes back", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(5_000);
    const first = markDelivery()!;
    const second = markDelivery()!;
    now.mockReturnValue(1_000);
    const third = markDelivery()!;
    expect(second).toBeGreaterThan(first);
    expect(third).toBeGreaterThan(second);
  });

  it("goes above a higher mark another tab wrote", () => {
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    document.cookie = `${LIVE_MARK_COOKIE}=9000; path=/`;
    expect(markDelivery()).toBe(9001);
  });

  it("says so (null) when the browser does not keep the cookie", () => {
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get: () => "",
      set: () => undefined,
    });
    try {
      expect(markDelivery()).toBeNull();
      expect(currentLiveMark()).toBeNull();
    } finally {
      delete (document as { cookie?: string }).cookie;
    }
  });
});
