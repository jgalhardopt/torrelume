/**
 * Verified LLM model ids.
 *
 * Verified 2026-09-16 against the official docs:
 *  - Gemini: https://ai.google.dev/gemini-api/docs/models
 *            https://ai.google.dev/gemini-api/docs/pricing
 *  - DeepSeek: https://api-docs.deepseek.com/quick_start/pricing
 *
 * Gemini — both `gemini-3.5-flash` and `gemini-3-flash-preview` (the two ids
 * already in `.env.example`) are real, currently-served model ids. Google's
 * models page now labels 3.5-flash "legacy" (newer stable Flash tiers exist:
 * gemini-3.6-flash, gemini-3.7-flash, gemini-3.8-flash), but 3.5-flash is
 * still live and documented, so the default was kept rather than swapped —
 * that's a product decision (cost/quality trade-off), not a verification gap.
 *
 * DeepSeek — the API `model` parameter is `deepseek-flash` (it currently
 * resolves to model version "DeepSeek-V4.1-Flash"). The dotted string
 * `deepseek-v4.1-flash`, previously the `.env.example` default, is NOT a
 * valid `model` value — it does not appear anywhere in the DeepSeek docs as
 * an API parameter, only "DeepSeek-V4.1-Flash" (capitalised, dash before
 * version) as the human-readable model-version label. The legacy ids
 * `deepseek-v4-flash` / `deepseek-v4-flash-vision-exp` are still accepted for
 * backward compatibility but are retired: DeepSeek now serves those requests
 * with deepseek-flash and bills at the Flash price. `deepseek-v4-pro`
 * (model version "DeepSeek-V4-Pro-0813") is the higher tier; DeepSeek's docs
 * say they extended its availability "after September 14, 2026".
 */

export const GEMINI_MODELS = {
  /**
   * Current stable Flash, JSON mode + responseSchema supported. Replaced `gemini-3.5-flash` on
   * 2026-12-10: Google deprecated 3.5 Flash and routes it to 3.6 Flash. Google doubles 3.6/3.8
   * Flash prices on 2027-01-01 ($0.75/$3.75 → $1.50/$7.50 per M tokens).
   */
  flash: "gemini-3.8-flash",
  /** Stable Flash-Lite, the cheaper tier (replaced the legacy `gemini-3-flash-preview`). */
  flashLite: "gemini-3.5-flash-lite",
} as const;

export const DEEPSEEK_MODELS = {
  /** Recommended alias — currently resolves to DeepSeek-V4.1-Flash. */
  flash: "deepseek-flash",
  /** Higher-capability tier — DeepSeek-V4-Pro-0813. */
  pro: "deepseek-v4-pro",
} as const;

export const DEFAULT_GEMINI_MODEL: string = GEMINI_MODELS.flash;
export const DEFAULT_DEEPSEEK_MODEL: string = DEEPSEEK_MODELS.flash;

/**
 * ADR-0010 — OpenRouter and Qwen Cloud. Model ids are not pinned to a
 * constant map like the two above: both catalogs move weekly and the Settings →
 * Modelos panel accepts a free-text id, so only the default (the first catalog
 * entry, `src/lib/llm/catalog.ts`) lives in code.
 */
export const DEFAULT_OPENROUTER_MODEL = "google/gemini-3.5-flash-lite";
export const DEFAULT_QWEN_MODEL = "qwen3.8-flash";
