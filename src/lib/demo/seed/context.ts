/** Helpers of the demo seed: stable ids, dates relative to the visit, and rows checked on the way in. */
import { createHash } from "node:crypto";

import { timeZone, type Locale } from "@/i18n/config";
import { addDays, localDate, zoneOffsetMs, zonedMidnight } from "../../calendar/time";
import { TABLES } from "../store/meta.generated";
import { DEFAULTS } from "../store/schema";
import type { Json, Row } from "../store/types";
import { coerce, columnOf, timestampText } from "../store/values";

export const MINUTE = 1;
export const HOUR = 60;
export const DAY = 24 * HOUR;

/** The same name always gives the same id, so links into the demo keep working. */
export function seedId(name: string): string {
  const hex = createHash("sha256").update(`demo-seed:${name}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** 0 ≤ n < 1, always the same for a name: variety without randomness. */
export const steady = (name: string): number =>
  createHash("sha256").update(name).digest().readUInt32BE(0) / 2 ** 32;

export type SeedContext = {
  readonly anchor: number;
  readonly locale: Locale;
  /** The text in the instance's language. */
  readonly t: (en: string, pt: string) => string;
  /** That many minutes before the visit began. */
  readonly ago: (minutes: number) => string;
  readonly ahead: (minutes: number) => string;
  /** A wall-clock time in the instance's zone: `at(1, "09:30")` is tomorrow at half past nine. */
  readonly at: (day: number, time: string) => string;
  /** The same as a date only. */
  readonly date: (day: number) => string;
};

export function seedContext(anchor: number, locale: Locale): SeedContext {
  const zone = timeZone();
  const today = localDate(new Date(anchor), zone);
  const stamp = (ms: number): string => timestampText(ms);
  return {
    anchor,
    locale,
    t: (en, pt) => (locale === "pt" ? pt : en),
    ago: (minutes) => stamp(anchor - minutes * 60_000),
    ahead: (minutes) => stamp(anchor + minutes * 60_000),
    at: (day, time) => {
      const [hours = 0, minutes = 0] = time.split(":").map(Number);
      const date = addDays(today, day);
      const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
      const wall = Date.UTC(y, m - 1, d, hours, minutes);
      const offset = zoneOffsetMs(
        new Date(wall - zoneOffsetMs(zonedMidnight(date, zone), zone)),
        zone,
      );
      return stamp(wall - offset);
    },
    date: (day) => addDays(today, day),
  };
}

/** A complete row: defaults and nulls filled in, unknown columns and wrong values refused. */
export function seedRow(table: string, values: Readonly<Record<string, Json | undefined>>): Row {
  for (const name of Object.keys(values)) columnOf(table, name);
  const defaults = DEFAULTS[table] ?? {};
  const row: Record<string, Json> = {};
  for (const [name, column] of Object.entries(TABLES[table]?.columns ?? {})) {
    row[name] = coerce(table, name, values[name] ?? defaults[name] ?? null);
    if (row[name] === null && !column.nullable) {
      throw new Error(`demo seed: ${table}.${name} needs a value`);
    }
  }
  return row;
}
