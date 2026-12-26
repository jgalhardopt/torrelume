/**
 * @vitest-environment node
 *
 * The Sentinela page's money and window labels: sub-cent amounts
 * keep four decimals, and the budget windows are named as the gateway's UTC day and month.
 */
import { describe, expect, it } from "vitest";

import { eur, MONTH_UTC, UTC_WINDOWS_NOTE, utcWindowsNote, zoneLabel } from "./format";

describe("eur", () => {
  // One money format across the app; sub-cent spend reads "< 0,01 €", never "0,0023 €".
  it("writes amounts under one cent as '< 0,01 €' instead of 0,00 €", () => {
    expect(eur(0.0023)).toMatch(/^<\s0,01\s€$/);
    expect(eur(0.0001)).toMatch(/^<\s0,01\s€$/);
  });

  it("keeps two decimals from one cent up, and for zero", () => {
    expect(eur(0)).toMatch(/^0,00\s€$/);
    expect(eur(0.01)).toMatch(/^0,01\s€$/);
    expect(eur(12.7)).toMatch(/^12,70\s€$/);
    expect(eur(1234.5)).toMatch(/^1234,50\s€$|^1\s?234,50\s€$/);
  });
});

describe("budget window labels", () => {
  it("say UTC, with a note on why", () => {
    expect(MONTH_UTC).toBe("mês (UTC)");
    expect(UTC_WINDOWS_NOTE).toMatch(/00:00 UTC/);
  });

  it.each([
    ["UTC", /00:00 UTC\.$/],
    ["Europe/Lisbon", /o dia começa às 00:00 UTC \(01:00 em Lisboa no verão\)\.$/],
    ["Asia/Kolkata", /00:00 UTC \(05:30 em Kolkata\)\.$/],
    ["America/New_York", /00:00 UTC \(19:00 em New York, 20:00 no verão\)\.$/],
    ["Pacific/Auckland", /00:00 UTC \(12:00 em Auckland, 13:00 no verão\)\.$/],
  ])("gives the hour of the UTC midnight in %s", (zone, note) => {
    expect(utcWindowsNote(zone, 2026)).toMatch(note);
  });

  it("names the zone by its city", () => {
    expect(["Europe/Lisbon", "America/Argentina/Buenos_Aires", "UTC"].map(zoneLabel)).toEqual([
      "Lisboa",
      "Buenos Aires",
      "UTC",
    ]);
  });
});
