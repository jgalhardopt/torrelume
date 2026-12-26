/**
 * Provider-agnostic LLM client contracts.
 * `gemini.ts` implements `LlmProvider` natively; `openai-compat.ts` implements
 * it for every OpenAI-compatible vendor (DeepSeek, OpenRouter, Qwen).
 * `triage.ts` resolves the primary/fallback chain from the `llm.triage` app
 * setting (`src/lib/settings/store.ts`), falling back to the legacy env vars.
 *
 * `TriageInput` reuses `AtlasPromptContext` (`src/lib/contracts/monitor.ts`,
 * docs/02 §3's frozen shape for the LLM user message: task JSON + project
 * name + origin + source + local time + quiet-hours flag) instead of
 * redefining it, so the prompt payload can never drift from the contract the
 * `/api/jarvis/monitor` route builds and validates.
 */
import type { AtlasVerdict } from "../contracts/common";
import type { AtlasPromptContext } from "../contracts/monitor";
import type { LlmProviderId } from "../settings/llm";

/**
 * One source of truth for the provider set: `LlmProviderId` (the Zod enum in
 * `src/lib/settings/llm.ts`, which the `llm.triage` setting and the UI use).
 * `LlmProviderName` stays as the adapter-layer spelling so its call sites
 * keep reading naturally — it is an alias, never a second list (ADR-0010).
 */
export type LlmProviderName = LlmProviderId;
export type { LlmProviderId };

export interface CompleteJsonPrompt {
  readonly system: string;
  readonly user: string;
}

export interface CompleteJsonOptions {
  readonly maxTokens: number;
  readonly temperature: number;
  readonly timeoutMs: number;
}

export interface LlmUsage {
  readonly input: number;
  readonly output: number;
}

export interface CompleteJsonResult {
  readonly text: string;
  readonly usage: LlmUsage;
  readonly raw?: unknown;
}

/** Implemented by `GeminiProvider` and `OpenAiCompatProvider` (and its subclasses). */
export interface LlmProvider {
  readonly name: LlmProviderName;
  readonly model: string;
  completeJson(prompt: CompleteJsonPrompt, opts: CompleteJsonOptions): Promise<CompleteJsonResult>;
}

/** The docs/02 §3 LLM user message payload — task fields plus prompt context. */
export type TriageInput = AtlasPromptContext;

/** `triage()`'s return shape: the frozen verdict JSON plus provider bookkeeping. */
export interface TriageResult {
  readonly verdict: AtlasVerdict;
  /** <= 200 chars, pt-PT, technical (docs/02 §3). */
  readonly summary: string;
  /** <= 120 chars. */
  readonly action: string;
  /** Not part of the frozen contract; set only if a provider ever adds it. */
  readonly confidence?: number;
  readonly usage: LlmUsage;
  readonly model: string;
  readonly provider: LlmProviderName;
}

export type LlmErrorKind =
  "auth" | "rate_limit" | "timeout" | "invalid_json" | "truncated" | "schema";

/**
 * Thrown by adapters and by `triage.ts`'s prompt parsing.
 *
 * - `auth`: missing/invalid API key (401/403, or no key configured at all).
 * - `rate_limit`: HTTP 429 after the single retry was exhausted.
 * - `timeout`: the request was aborted (`AbortController`) or failed before
 *   any response was received (DNS/connection failure).
 * - `invalid_json`: a JSON.parse failure — either the HTTP body itself
 *   (adapter layer) or the LLM's generated reply text (`parseTriage`).
 * - `truncated`: a 2xx response with no `content` because a reasoning model
 *   spent the whole `max_tokens` budget on `reasoning_content`
 *   (`finish_reason: "length"`).
 * - `schema`: valid JSON that fails `atlasVerdictJsonSchema`, or a non-2xx/
 *   non-429/401/403 HTTP status (the response violated the expected contract).
 */
export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  readonly provider: LlmProviderName;

  constructor(
    kind: LlmErrorKind,
    provider: LlmProviderName,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "LlmError";
    this.kind = kind;
    this.provider = provider;
  }
}
