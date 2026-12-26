/**
 * @vitest-environment node
 *
 * The owner's day in the instance's time zone: its key, and the instant it began, on days that are not
 * 24 hours long. The budget keys stay UTC (rules.test.ts).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { localDayKey, localDayStart } from "./time";

const start = (now: string, zone: string) => localDayStart(new Date(now), zone).toISOString();

afterEach(() => vi.unstubAllEnvs());

describe("localDayStart", () => {
  it.each([
    // now, zone, the instant the local day began
    ["2026-11-12T11:30:00Z", "UTC", "2026-11-12T00:00:00.000Z"],
    ["2026-07-15T23:30:00Z", "Europe/Lisbon", "2026-07-15T23:00:00.000Z"],
    ["2026-07-15T22:59:59Z", "Europe/Lisbon", "2026-07-14T23:00:00.000Z"],
    ["2026-11-12T03:00:00Z", "America/New_York", "2026-11-11T05:00:00.000Z"],
    ["2026-11-12T03:00:00Z", "Asia/Kolkata", "2026-11-11T18:30:00.000Z"],
    // the first instant of the day itself
    ["2026-11-11T18:30:00Z", "Asia/Kolkata", "2026-11-11T18:30:00.000Z"],
    // 23 h: clocks go forward at 02:00, long after midnight
    ["2026-03-08T20:00:00Z", "America/New_York", "2026-03-08T05:00:00.000Z"],
    // 25 h: the last hour of the day clocks go back
    ["2026-11-02T04:30:00Z", "America/New_York", "2026-11-01T04:00:00.000Z"],
    ["2026-10-25T23:30:00Z", "Europe/Lisbon", "2026-10-24T23:00:00.000Z"],
    // midnight does not exist: the day begins at 01:00 (Santiago, 6 September 2026)
    ["2026-09-06T15:00:00Z", "America/Santiago", "2026-09-06T04:00:00.000Z"],
  ])("%s in %s began at %s", (now, zone, expected) => {
    expect(start(now, zone)).toBe(expected);
  });

  it("follows APP_TIMEZONE, and falls back to UTC for a name that does not exist", () => {
    const now = new Date("2026-11-12T03:00:00Z");
    vi.stubEnv("APP_TIMEZONE", "America/New_York");
    expect([localDayKey(now), localDayStart(now).toISOString()]).toEqual([
      "2026-11-11",
      "2026-11-11T05:00:00.000Z",
    ]);
    vi.stubEnv("APP_TIMEZONE", "Mars/Olympus");
    expect([localDayKey(now), localDayStart(now).toISOString()]).toEqual([
      "2026-11-12",
      "2026-11-12T00:00:00.000Z",
    ]);
  });
});
