/**
 * The live `SummariseFn`: the `llm.triage` chain (ADR-0010), primary then fallback, each
 * only when its key is set; the same seam as `src/lib/crm/transcript.ts`. Logs the provider, the
 * model and an error kind only (an `LlmError`'s cause may quote the reply, which quotes the call).
 */
import { tr } from "@/i18n/voice";
import "server-only";

import { providerKeyPresent } from "@/lib/llm/env";
import { createProvider } from "@/lib/llm/triage";
import { LlmError, type LlmProvider, type LlmProviderName } from "@/lib/llm/types";
import { log } from "@/lib/log";
import type { LlmChoice, LlmTriageSettings } from "@/lib/settings/llm";
import { resolveTriageSettings } from "@/lib/settings/store";

import { SUMMARY_SYSTEM_PROMPT, type SummariseFn, type SummaryInput } from "./summary";

const COMPLETE_OPTS = { maxTokens: 2048, temperature: 0.2, timeoutMs: 45_000 } as const;

export function parseSummaryReply(text: string): string | null {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  try {
    const value = JSON.parse(fenced ? (fenced[1] ?? "") : trimmed) as { resumo?: unknown };
    return typeof value.resumo === "string" && value.resumo.trim() !== ""
      ? value.resumo.trim()
      : null;
  } catch {
    return null;
  }
}

export function createLlmSummariser(
  options: {
    readonly chain?: LlmTriageSettings;
    readonly providers?: Partial<Record<LlmProviderName, LlmProvider>>;
    readonly keyPresent?: (provider: LlmProviderName) => boolean;
  } = {},
): SummariseFn {
  return async (input: SummaryInput) => {
    const chain = options.chain ?? (await resolveTriageSettings());
    const keyPresent = options.keyPresent ?? providerKeyPresent;
    const steps = (
      chain.fallback === null ? [chain.primary] : [chain.primary, chain.fallback]
    ).filter(
      (step: LlmChoice) =>
        options.providers?.[step.provider] !== undefined || keyPresent(step.provider),
    );
    const prompt = {
      system: SUMMARY_SYSTEM_PROMPT,
      user: [
        tr("Call tools:"),
        input.tools,
        "",
        tr("Transcript (between the markers):"),
        "<<<TRANSCRICAO",
        input.transcript,
        "TRANSCRICAO>>>",
      ].join("\n"),
    };
    for (const step of steps) {
      try {
        const provider =
          options.providers?.[step.provider] ?? createProvider(step.provider, step.model);
        const result = await provider.completeJson(prompt, COMPLETE_OPTS);
        const text = parseSummaryReply(result.text);
        if (text === null) throw new LlmError("schema", step.provider, "summary without resumo");
        log("info", "voice.summary", { provider: step.provider, model: provider.model });
        return text;
      } catch (err) {
        log("warn", "voice.summary_model_failed", {
          provider: step.provider,
          kind: err instanceof LlmError ? err.kind : "unknown",
        });
      }
    }
    return null;
  };
}
