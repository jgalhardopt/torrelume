/**
 * The agent-workspace limits and pure helpers the browser needs, with no dependency.
 *
 * `./mandate` imports the key helpers (`src/lib/crypto/tokens`, Node `crypto`) and `./report`
 * imports `./mandate`, so a client component that imported either for a number would pull
 * `node:crypto` into the browser bundle (webpack refuses it). The values live here once;
 * `./mandate` and `./report` re-export them, so server code and the tests keep importing them
 * from where they always did.
 */
import type { Enums } from "@/lib/db/types";

/* mandates (docs/01 §9.14.2, migration 039) ------------------------------------------------------ */

export const MANDATE_MAX_PROJECTS = 50;
export const MANDATE_MAX_MODELS = 30;
export const MANDATE_MAX_TTL_DAYS = 366;
export const MANDATE_REASON_MAX = 500;

/** Default lifetime by role (the `mandates_before_write` trigger): loops 90 days, the rest 30. */
export function defaultMandateTtlDays(role: Enums<"mandate_role"> | null): number {
  return role === "checker" ? 90 : 30;
}

/**
 * The latest expiry the database accepts for a mandate (`mandates_expiry_window`, 039): 366 days
 * after creation. The Sentinela page's "prolongar" never offers more.
 */
export function maxMandateExpiry(createdAt: string): Date {
  return new Date(Date.parse(createdAt) + MANDATE_MAX_TTL_DAYS * 86_400_000);
}

/**
 * Splits a model list against the gateway's price list: an API mandate may only keep the priced
 * ones (`mint_mandate_key` refuses the rest, migration 070). Order follows the input; duplicates go.
 */
export function splitPricedModels(
  models: readonly string[],
  priced: ReadonlySet<string>,
): { readonly priced: string[]; readonly unpriced: string[] } {
  const unique = [...new Set(models)];
  return {
    priced: unique.filter((model) => priced.has(model)),
    unpriced: unique.filter((model) => !priced.has(model)),
  };
}

/* reports and phase (docs/01 §9.14.5–6, migration 041) -------------------------------------------- */

/** The working order shown on the project card; `paused` sits outside it. */
export const PROJECT_PHASE_FLOW = [
  "idea",
  "discovery",
  "proposal",
  "build",
  "review",
  "launch",
  "maintain",
] as const satisfies readonly Enums<"project_phase">[];

export const REPORT_BODY_MAX = 200_000;
export const REPORT_TITLE_MAX = 200;
export const PHASE_NOTE_MAX = 500;
