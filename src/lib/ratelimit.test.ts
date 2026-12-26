/**
 * @vitest-environment node
 *
 * Sliding-window limiter.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { createRateLimiter, rateLimit, resetRateLimit, retryAfterSeconds } from "./ratelimit";

function fakeClock(start = 1_000_000) {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

describe("createRateLimiter", () => {
  it("allows hits up to the limit and reports the remaining budget", () => {
    const clock = fakeClock();
    const limiter = createRateLimiter(clock.now);

    expect(limiter.check("ip", { limit: 3, windowMs: 1000 })).toEqual({
      ok: true,
      remaining: 2,
      retryAfterMs: 0,
    });
    expect(limiter.check("ip", { limit: 3, windowMs: 1000 }).remaining).toBe(1);
    expect(limiter.check("ip", { limit: 3, windowMs: 1000 }).remaining).toBe(0);
  });

  it("blocks the hit past the limit and reports when the window reopens", () => {
    const clock = fakeClock();
    const limiter = createRateLimiter(clock.now);
    const options = { limit: 2, windowMs: 60_000 };

    limiter.check("ip", options);
    clock.advance(10_000);
    limiter.check("ip", options);

    clock.advance(5_000);
    const blocked = limiter.check("ip", options);
    expect(blocked.ok).toBe(false);
    expect(blocked.remaining).toBe(0);
    // The oldest hit was 15 s ago, so 45 s of the 60 s window remain.
    expect(blocked.retryAfterMs).toBe(45_000);
  });

  it("slides: an old hit leaving the window frees a slot", () => {
    const clock = fakeClock();
    const limiter = createRateLimiter(clock.now);
    const options = { limit: 1, windowMs: 1000 };

    expect(limiter.check("ip", options).ok).toBe(true);
    expect(limiter.check("ip", options).ok).toBe(false);

    clock.advance(1001);
    expect(limiter.check("ip", options).ok).toBe(true);
  });

  it("keeps blocking while the caller keeps hammering inside the window", () => {
    const clock = fakeClock();
    const limiter = createRateLimiter(clock.now);
    const options = { limit: 1, windowMs: 1000 };

    limiter.check("ip", options);
    for (let i = 0; i < 5; i += 1) {
      clock.advance(100);
      expect(limiter.check("ip", options).ok).toBe(false);
    }
    // Rejected hits are not recorded, so the window still reopens 1 s after the
    // single accepted hit rather than being extended by the flood.
    clock.advance(500);
    expect(limiter.check("ip", options).ok).toBe(true);
  });

  it("keeps keys independent", () => {
    const clock = fakeClock();
    const limiter = createRateLimiter(clock.now);
    const options = { limit: 1, windowMs: 1000 };

    expect(limiter.check("a", options).ok).toBe(true);
    expect(limiter.check("b", options).ok).toBe(true);
    expect(limiter.check("a", options).ok).toBe(false);
  });

  it("treats a non-positive limit as closed", () => {
    const limiter = createRateLimiter(fakeClock().now);
    expect(limiter.check("ip", { limit: 0, windowMs: 1000 })).toEqual({
      ok: false,
      remaining: 0,
      retryAfterMs: 1000,
    });
  });

  it("prunes keys nobody has touched for a full window", () => {
    const clock = fakeClock();
    const limiter = createRateLimiter(clock.now);
    const options = { limit: 5, windowMs: 60_000 };

    for (let i = 0; i < 50; i += 1) limiter.check(`scan-${i}`, options);
    expect(limiter.size()).toBe(50);

    // The sweep only runs on the next call, once a minute has gone by.
    clock.advance(60_001);
    limiter.check("fresh", options);
    expect(limiter.size()).toBe(1);
  });

  it("reset() forgets one key or all of them", () => {
    const limiter = createRateLimiter(fakeClock().now);
    const options = { limit: 1, windowMs: 1000 };

    limiter.check("a", options);
    limiter.check("b", options);
    limiter.reset("a");
    expect(limiter.check("a", options).ok).toBe(true);
    expect(limiter.check("b", options).ok).toBe(false);

    limiter.reset();
    expect(limiter.size()).toBe(0);
  });
});

describe("retryAfterSeconds", () => {
  it("rounds up to whole seconds and never returns 0", () => {
    expect(retryAfterSeconds(1)).toBe(1);
    expect(retryAfterSeconds(1000)).toBe(1);
    expect(retryAfterSeconds(1001)).toBe(2);
    expect(retryAfterSeconds(45_000)).toBe(45);
  });
});

describe("the process-wide limiter", () => {
  beforeEach(() => {
    resetRateLimit();
  });

  it("shares state across calls", () => {
    const options = { limit: 2, windowMs: 60_000 };
    expect(rateLimit("shared", options).ok).toBe(true);
    expect(rateLimit("shared", options).ok).toBe(true);
    expect(rateLimit("shared", options).ok).toBe(false);
  });
});
