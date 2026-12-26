/**
 * `llm.triage` app setting (ADR-0010, docs/01 §9.12).
 *
 * CONTRACT FILE: the shape below is frozen for the UI (`ModelsPanel`) and the loader/actions.
 * `resolveTriageSettings` etc. live in `./store.ts`; the UI imports only the
 * types and defaults from here.
 */
import { z } from "zod";

export const LLM_PROVIDER_NAMES = ["gemini", "deepseek", "openrouter", "qwen"] as const;
export type LlmProviderId = (typeof LLM_PROVIDER_NAMES)[number];

export const llmChoiceSchema = z.object({
  provider: z.enum(LLM_PROVIDER_NAMES),
  /** A catalog id or any free-text model id the provider accepts (1..120 chars). */
  model: z.string().trim().min(1).max(120),
});
export type LlmChoice = z.infer<typeof llmChoiceSchema>;

export const llmTriageSettingsSchema = z.object({
  primary: llmChoiceSchema,
  fallback: llmChoiceSchema.nullable(),
});
export type LlmTriageSettings = z.infer<typeof llmTriageSettingsSchema>;

/** `app_settings.key` for the triage chain. */
export const LLM_TRIAGE_SETTING_KEY = "llm.triage";

/** The default: two vendors, cheapest reliable pair. */
export const DEFAULT_LLM_TRIAGE_SETTINGS: LlmTriageSettings = {
  primary: { provider: "deepseek", model: "deepseek-flash" },
  fallback: { provider: "openrouter", model: "google/gemini-3.5-flash-lite" },
};
