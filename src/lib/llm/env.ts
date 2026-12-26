/**
 * "Is this provider usable on this deployment?" (ADR-0010).
 *
 * Keys never leave the environment and never reach the browser: this module
 * answers a boolean and nothing else, so the Settings → Modelos panel can grey
 * out a provider with no key without the page ever handling the key itself.
 * Read on the server only (the page loader and `src/actions/llm-settings.ts`);
 * `process.env.OPENROUTER_API_KEY` is `undefined` in a client bundle, which
 * would report a present key as absent.
 */
import { catalogProvider } from "./catalog";
import type { LlmProviderId } from "./types";

/** True when the env var named by the catalog entry holds a non-empty value. */
export function providerKeyPresent(id: LlmProviderId): boolean {
  const value = process.env[catalogProvider(id).envKey];
  return typeof value === "string" && value.trim().length > 0;
}

/** `{ gemini: true, deepseek: false, … }` — one call for the whole panel. */
export function providerKeyPresence(): Readonly<Record<LlmProviderId, boolean>> {
  return {
    gemini: providerKeyPresent("gemini"),
    deepseek: providerKeyPresent("deepseek"),
    openrouter: providerKeyPresent("openrouter"),
    qwen: providerKeyPresent("qwen"),
  };
}
