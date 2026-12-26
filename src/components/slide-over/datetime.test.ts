import { afterEach, describe, expect, it } from "vitest";

import { parseQuickTask } from "@/components/tasks/QuickAddTasks";
import { formatDateTime } from "@/lib/format";

import { fromLocalInput, toLocalInput } from "./datetime";

const root = document.documentElement;
const inZone = (zone: string) => root.setAttribute("data-tz", zone);

afterEach(() => inZone("Europe/Lisbon"));

/**
 * The deadline used to be typed in the browser's time and shown in the instance's: 17:00 typed in
 * New York read 22:00 in the app. These pass whatever zone the test machine is in.
 */
describe("deadline inputs", () => {
  it.each([
    ["Europe/Lisbon", "2026-12-30T17:00:00.000Z"],
    ["America/New_York", "2026-12-30T22:00:00.000Z"],
    ["Asia/Kolkata", "2026-12-30T11:30:00.000Z"],
    ["UTC", "2026-12-30T17:00:00.000Z"],
  ])("reads 17:00 as the instance's 17:00 in %s, and shows it back", (zone, instant) => {
    inZone(zone);
    const iso = fromLocalInput("2026-12-30T17:00");
    expect(iso).toBe(instant);
    expect(toLocalInput(iso)).toBe("2026-12-30T17:00");
    expect(formatDateTime(iso)).toBe("30 dez 2026, 17:00");
  });

  it("follows summer time", () => {
    expect(fromLocalInput("2026-07-01T09:00")).toBe("2026-07-01T08:00:00.000Z");
    inZone("America/New_York");
    expect(fromLocalInput("2026-07-01T09:00")).toBe("2026-07-01T13:00:00.000Z");
  });

  it("refuses what is not on a calendar or a clock", () => {
    for (const value of ["", "  ", "soon", "2026-02-31T10:00", "2026-01-01T25:00", "2026-01-01"]) {
      expect(fromLocalInput(value), value).toBeNull();
    }
    expect(toLocalInput(null)).toBe("");
    expect(toLocalInput("nope")).toBe("");
  });

  it("ends a quick-add date on that day in the instance's zone", () => {
    inZone("America/New_York");
    const draft = parseQuickTask("Ship the report 2026-09-30");
    expect(draft?.deadline_at).toBe("2026-10-01T03:59:00.000Z");
    expect(formatDateTime(draft?.deadline_at)).toBe("30 set 2026, 23:59");
    expect(parseQuickTask("Ship 2026-02-31")?.title).toBe("Ship 2026-02-31");
  });
});
