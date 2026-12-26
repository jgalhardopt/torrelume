/**
 * Token pricing, USD per 1,000,000 tokens.
 *
 * VERIFY before relying on this for real billing decisions — recorded
 * 2026-09-16/17 from the official pricing pages:
 *  - Gemini: https://ai.google.dev/gemini-api/docs/pricing (Standard tier, paid)
 *  - DeepSeek: https://api-docs.deepseek.com/quick_start/pricing (peak hours,
 *    cache-miss — the conservative rate; DeepSeek is up to 50x cheaper
 *    off-peak or on a cache hit, see that page for the full table)
 *  - OpenRouter: https://openrouter.ai/models (list price of the default route)
 *
 * The table is **derived from `catalog.ts`** rather than typed out twice: the
 * catalog is what the Settings → Modelos panel shows the owner, so a price the
 * panel advertises is by construction the price this module bills against
 * (ADR-0010). A catalog entry with `input`/`output` `null` — Qwen Cloud Token
 * Plan, which bills prepaid credits, not dollars — deliberately has no row, and
 * `estimateCostUsd` returns `null` for it: an unknown price is not a zero price.
 */
import { LLM_CATALOG } from "./catalog";
import {
  DEFAULT_DEEPSEEK_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  DEFAULT_QWEN_MODEL,
} from "./models";
import type { LlmProviderName, LlmUsage } from "./types";

interface PricePerMillion {
  readonly input: number;
  readonly output: number;
}

function buildPricing(): Readonly<Record<string, PricePerMillion>> {
  const table: Record<string, PricePerMillion> = {};
  for (const provider of LLM_CATALOG) {
    for (const model of provider.models) {
      if (model.input === null || model.output === null) continue;
      table[model.id] = { input: model.input, output: model.output };
    }
  }
  return table;
}

export const PRICING_USD_PER_MILLION: Readonly<Record<string, PricePerMillion>> = buildPricing();

const DEFAULT_MODEL_BY_PROVIDER: Readonly<Record<LlmProviderName, string>> = {
  gemini: DEFAULT_GEMINI_MODEL,
  deepseek: DEFAULT_DEEPSEEK_MODEL,
  openrouter: DEFAULT_OPENROUTER_MODEL,
  qwen: DEFAULT_QWEN_MODEL,
};

/**
 * Estimated USD cost of one `triage()` call, or `null` when the model has no
 * published per-token price (Qwen Token Plan, or any free-text model id the
 * owner typed into Settings). Callers must render "—" for `null` rather than
 * "$0.000000", which would read as "this call was free".
 *
 * `model` defaults to the provider's default (see `models.ts`) when omitted,
 * but callers that already have a `TriageResult` should pass `result.model` —
 * the model that actually served the request may differ from the default.
 */
export function estimateCostUsd(
  provider: LlmProviderName,
  usage: LlmUsage,
  model?: string,
): number | null {
  const key = model ?? DEFAULT_MODEL_BY_PROVIDER[provider];
  const price = PRICING_USD_PER_MILLION[key];
  if (!price) return null;
  return (usage.input / 1_000_000) * price.input + (usage.output / 1_000_000) * price.output;
}
