/**
 * @vitest-environment node
 *
 * Quiet hours are a question about the instance's zone (Lisbon in this suite), so every case here
 * pins a UTC instant and asserts what the owner's clock says, including both 2026 DST
 * switches (29 Mar, 25 Oct).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_QUIET_HOURS,
  isInWindow,
  isQuietHours,
  localIsoDateTime,
  minutesOfLocalDay,
  parseQuietHours,
} from "./quiet-hours";

const at = (iso: string): Date => new Date(iso);

afterEach(() => {
  delete process.env.ATLAS_QUIET_HOURS;
});

describe("parseQuietHours", () => {
  it("parses the default window and marks the midnight wrap", () => {
    expect(parseQuietHours(DEFAULT_QUIET_HOURS)).toEqual({
      startMinutes: 23 * 60,
      endMinutes: 8 * 60,
      crossesMidnight: true,
    });
  });

  it("parses a same-day window", () => {
    expect(parseQuietHours("09:30-17:00")).toEqual({
      startMinutes: 9 * 60 + 30,
      endMinutes: 17 * 60,
      crossesMidnight: false,
    });
  });

  it("returns null for junk, an empty window and out-of-range values", () => {
    expect(parseQuietHours(undefined)).toBeNull();
    expect(parseQuietHours("")).toBeNull();
    expect(parseQuietHours("23h-8h")).toBeNull();
    expect(parseQuietHours("08:00-08:00")).toBeNull();
    expect(parseQuietHours("25:00-08:00")).toBeNull();
    expect(parseQuietHours("23:00-08:99")).toBeNull();
  });
});

describe("isInWindow", () => {
  const wrapping = parseQuietHours("23:00-08:00")!;
  const sameDay = parseQuietHours("09:00-17:00")!;

  it("includes both sides of midnight for a wrapping window", () => {
    expect(isInWindow(23 * 60, wrapping)).toBe(true);
    expect(isInWindow(3 * 60, wrapping)).toBe(true);
    expect(isInWindow(8 * 60, wrapping)).toBe(false); // end is exclusive
    expect(isInWindow(22 * 60 + 59, wrapping)).toBe(false);
  });

  it("is a plain interval for a same-day window", () => {
    expect(isInWindow(9 * 60, sameDay)).toBe(true);
    expect(isInWindow(17 * 60, sameDay)).toBe(false);
    expect(isInWindow(2 * 60, sameDay)).toBe(false);
  });
});

describe("minutesOfLocalDay", () => {
  it("uses Lisbon winter time (UTC+0)", () => {
    expect(minutesOfLocalDay(at("2026-01-15T22:30:00Z"))).toBe(22 * 60 + 30);
  });

  it("uses Lisbon summer time (UTC+1)", () => {
    expect(minutesOfLocalDay(at("2026-07-15T22:30:00Z"))).toBe(23 * 60 + 30);
  });
});

describe("isQuietHours", () => {
  it("is quiet at 23:30 local in winter", () => {
    expect(isQuietHours(at("2026-01-15T23:30:00Z"), "23:00-08:00")).toBe(true);
  });

  it("is quiet at 23:30 local in summer (22:30 UTC)", () => {
    expect(isQuietHours(at("2026-07-15T22:30:00Z"), "23:00-08:00")).toBe(true);
  });

  it("is not quiet at 22:30 local in summer (21:30 UTC)", () => {
    expect(isQuietHours(at("2026-07-15T21:30:00Z"), "23:00-08:00")).toBe(false);
  });

  it("is quiet just before the March DST jump and after it", () => {
    // 2026-03-29 01:00 UTC: Lisbon goes 01:00 → 02:00.
    expect(isQuietHours(at("2026-03-29T00:30:00Z"), "23:00-08:00")).toBe(true); // 00:30 local
    expect(isQuietHours(at("2026-03-29T02:30:00Z"), "23:00-08:00")).toBe(true); // 03:30 local
    expect(isQuietHours(at("2026-03-29T07:30:00Z"), "23:00-08:00")).toBe(false); // 08:30 local
  });

  it("flips at the October DST fallback for the same wall-clock UTC time", () => {
    // 2026-10-25 01:00 UTC: Lisbon goes 02:00 → 01:00.
    expect(isQuietHours(at("2026-10-24T07:30:00Z"), "23:00-08:00")).toBe(false); // 08:30 local
    expect(isQuietHours(at("2026-10-25T07:30:00Z"), "23:00-08:00")).toBe(true); // 07:30 local
  });

  it("reads ATLAS_QUIET_HOURS when no window is passed", () => {
    process.env.ATLAS_QUIET_HOURS = "09:00-17:00";
    expect(isQuietHours(at("2026-01-15T10:00:00Z"))).toBe(true);
    expect(isQuietHours(at("2026-01-15T23:30:00Z"))).toBe(false);
  });

  it("uses the default window only when the variable is unset or blank", () => {
    expect(isQuietHours(at("2026-01-15T23:30:00Z"))).toBe(true);
    expect(isQuietHours(at("2026-01-15T23:30:00Z"), " ")).toBe(true);
  });

  it.each(["off", "08:00-08:00", "23h-8h"])("%s means never quiet", (spec) => {
    expect(isQuietHours(at("2026-01-15T23:30:00Z"), spec)).toBe(false);
    expect(isQuietHours(at("2026-01-15T12:00:00Z"), spec)).toBe(false);
  });

  it("follows APP_TIMEZONE", () => {
    vi.stubEnv("APP_TIMEZONE", "America/New_York");
    expect(isQuietHours(at("2026-01-15T23:30:00Z"), "23:00-08:00")).toBe(false); // 18:30 there
    expect(isQuietHours(at("2026-01-16T05:30:00Z"), "23:00-08:00")).toBe(true); // 00:30
    expect(localIsoDateTime(at("2026-01-16T05:30:00Z"))).toBe("2026-01-16T00:30:00-05:00");
    vi.unstubAllEnvs();
  });
});

describe("localIsoDateTime", () => {
  it("carries the +01:00 offset in summer", () => {
    expect(localIsoDateTime(at("2026-07-15T22:30:00Z"))).toBe("2026-07-15T23:30:00+01:00");
  });

  it("carries the +00:00 offset in winter", () => {
    expect(localIsoDateTime(at("2026-01-15T22:30:00Z"))).toBe("2026-01-15T22:30:00+00:00");
  });
});
