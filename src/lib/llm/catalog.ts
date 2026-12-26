/**
 * Provider and model catalog for Settings → Modelos (ADR-0010).
 *
 * CONTRACT FILE: shape frozen for the UI. Prices are USD per million tokens (input/output),
 * `null` when unknown (Qwen Token Plan bills credits, not dollars). Keep
 * this in sync with `pricing.ts` and `models.ts`.
 */
import { tr } from "@/i18n/atlas";
import type { LlmProviderId } from "@/lib/settings/llm";

export type CatalogModel = {
  readonly id: string;
  readonly label: string;
  readonly input: number | null;
  readonly output: number | null;
  readonly note?: string;
};

export type CatalogProvider = {
  readonly id: LlmProviderId;
  readonly label: string;
  /** Environment variable that must be present for this provider to be selectable. */
  readonly envKey: string;
  readonly docsUrl: string;
  readonly models: readonly CatalogModel[];
};

export const LLM_CATALOG: readonly CatalogProvider[] = [
  {
    id: "deepseek",
    label: tr("DeepSeek (direct)"),
    envKey: "DEEPSEEK_API_KEY",
    docsUrl: "https://api-docs.deepseek.com/quick_start/pricing",
    models: [
      { id: "deepseek-flash", label: "DeepSeek V4.1 Flash", input: 0.3, output: 1.2 },
      { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro", input: 1.32, output: 3.96 },
    ],
  },
  {
    id: "gemini",
    label: tr("Google Gemini (direct)"),
    envKey: "GEMINI_API_KEY",
    docsUrl: "https://ai.google.dev/gemini-api/docs/pricing",
    models: [
      // Priced at Google's 2027-01-01 rates (3.8 Flash doubles from $0.75/$3.75 that day).
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", input: 1.5, output: 7.5 },
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", input: 0.3, output: 2.5 },
    ],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    envKey: "OPENROUTER_API_KEY",
    docsUrl: "https://openrouter.ai/models",
    models: [
      // 3.1 Flash Lite left the list on 2026-12-10: Google may shut it down from 2027-05-07.
      {
        id: "google/gemini-3.5-flash-lite",
        label: "Gemini 3.5 Flash Lite",
        input: 0.3,
        output: 2.5,
      },
      { id: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash", input: 1.5, output: 7.5 },
      {
        id: "deepseek/deepseek-v4.1-flash",
        label: "DeepSeek V4.1 Flash",
        input: 0.15,
        output: 0.6,
      },
      { id: "qwen/qwen3-30b-a3b-instruct-2507", label: "Qwen3 30B A3B", input: 0.05, output: 0.19 },
    ],
  },
  {
    id: "qwen",
    label: tr("Qwen Cloud (direct)"),
    envKey: "QWEN_API_KEY",
    docsUrl: "https://docs.qwencloud.com/developer-guides/getting-started/text-generation-models",
    models: [
      {
        id: "qwen3.8-flash",
        label: "Qwen 3.8 Flash",
        input: null,
        output: null,
        note: "Token Plan credits",
      },
      {
        id: "qwen3.7-plus",
        label: "Qwen 3.7 Plus",
        input: null,
        output: null,
        note: "Token Plan credits",
      },
      {
        id: "qwen3.8-max",
        label: "Qwen 3.8 Max",
        input: null,
        output: null,
        note: "Token Plan credits",
      },
    ],
  },
];

export function catalogProvider(id: LlmProviderId): CatalogProvider {
  const found = LLM_CATALOG.find((provider) => provider.id === id);
  if (found === undefined) throw new Error(`unknown LLM provider: ${id}`);
  return found;
}
