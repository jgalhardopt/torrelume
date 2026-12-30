/**
 * The starting roles (ADR-0032 D3). A role is only a shortcut that fills in a grant; the database
 * knows levels, not roles. `presets.test.ts` holds this against the matrix the database is tested
 * with (`supabase/tests/160-access-matrix.test.sql`).
 */
import type { Database } from "@/lib/db/types";

export type AccessLevel = Database["public"]["Enums"]["access_level"];
/** The parts a grant gives, one by one. The base comes with any grant. */
export const PARTS = ["work", "docs", "clients", "money"] as const;
export type Part = (typeof PARTS)[number];

export type AccessLevels = Readonly<Record<Part, AccessLevel>> & {
  /** May change the project's own texts and phase. */
  readonly lead: boolean;
};

export const PRESETS = {
  lead: { lead: true, work: "write", docs: "write", clients: "write", money: "none" },
  team: { lead: false, work: "write", docs: "write", clients: "none", money: "none" },
  accounts: { lead: false, work: "read", docs: "read", clients: "read", money: "write" },
  reader: { lead: false, work: "read", docs: "read", clients: "none", money: "none" },
} as const satisfies Readonly<Record<string, AccessLevels>>;
export type Preset = keyof typeof PRESETS;

/** The role these levels are, or `custom`. */
export function presetOf(levels: AccessLevels): Preset | "custom" {
  const same = (preset: AccessLevels) =>
    preset.lead === levels.lead && PARTS.every((part) => preset[part] === levels[part]);
  return (Object.keys(PRESETS) as Preset[]).find((name) => same(PRESETS[name])) ?? "custom";
}
