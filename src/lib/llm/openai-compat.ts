/**
 * One OpenAI-compatible `/chat/completions` adapter for every vendor that
 * speaks that dialect (ADR-0010 decision 1). DeepSeek, OpenRouter
 * and Qwen Cloud differ only in base URL, key and a couple of headers, so they
 * share this class; Gemini keeps its native adapter (`gemini.ts`).
 *
 * The body is exactly what `DeepseekProvider` posts —
 * `response_format: { type: "json_object" }`, `temperature`, `max_tokens` —
 * plus one vendor quirk: Qwen3.x models are hybrid-thinking, so the request
 * carries `enable_thinking: false`. Without it the whole budget is spent on
 * reasoning tokens and the JSON reply comes back empty
 * (https://docs.qwencloud.com — "Thinking mode"). Other vendors ignore unknown
 * body fields, but it is sent only for `qwen` so nothing else can trip on it.
 *
 * Reasoning is not a Qwen quirk: `deepseek-flash` (V4.1 Flash) also
 * answers through `reasoning_content` before filling `content`, so its budget
 * has to fit the thinking *and* the JSON. When it does not, the 2xx body has an
 * empty `content` with `finish_reason: "length"`; that is reported as
 * `truncated`, not as a provider contract violation.
 *
 * `fetch` only, no `openai` SDK dependency.
 */
import { appName } from "@/i18n/config";
import { configuredSiteUrl } from "@/lib/site-url";

import { catalogProvider } from "./catalog";
import { httpError, postJsonWithRetry, safeJsonParse } from "./http";
import {
  LlmError,
  type CompleteJsonOptions,
  type CompleteJsonPrompt,
  type CompleteJsonResult,
  type LlmProvider,
  type LlmProviderName,
} from "./types";

export interface OpenAiCompatConfig {
  readonly name: LlmProviderName;
  /** Root of the OpenAI-compatible API, no trailing slash (`/chat/completions` is appended). */
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  /** Vendor-specific headers (OpenRouter's attribution pair, for example). */
  readonly extraHeaders?: Readonly<Record<string, string>>;
  /** Human label used in error messages only — never anything key-shaped. */
  readonly label?: string;
}

interface ChatCompletionsSuccessBody {
  choices?: Array<{
    message?: {
      content?: string;
      /** Reasoning models (DeepSeek V4.x, hybrid Qwen) put their thinking here. */
      reasoning_content?: string;
    };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
  };
}

interface ChatCompletionsErrorBody {
  error?: { type?: string; code?: string | number };
}

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/**
 * OpenRouter's attribution headers (openrouter.ai/docs): the install's own public address and
 * name. Without a configured address neither is sent.
 */
export function openRouterHeaders(): Readonly<Record<string, string>> {
  const site = configuredSiteUrl();
  if (site === null) return {};
  const headers: Record<string, string> = { "HTTP-Referer": site };
  // A header value is ASCII; an app name that is not is left out rather than failing the call.
  if (/^[\x20-\x7e]+$/.test(appName())) headers["X-Title"] = appName();
  return headers;
}

export const DEEPSEEK_BASE_URL = "https://api.deepseek.com";

/** Qwen Cloud Token Plan (`sk-sp-…` keys) and the international DashScope endpoint. */
export const QWEN_TOKEN_PLAN_BASE_URL =
  "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1";
export const QWEN_DASHSCOPE_BASE_URL = "https://dashscope-intl.aliyuncs.com/compatible-mode/v1";

/**
 * `QWEN_BASE_URL` wins when set; otherwise the endpoint is chosen from the key
 * prefix, because a Token Plan key is rejected by DashScope and vice versa
 * (ADR-0010: `sk-sp-…` → Token Plan, anything else → DashScope international).
 */
export function resolveQwenBaseUrl(apiKey: string, override?: string): string {
  const explicit = override?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  return apiKey.startsWith("sk-sp-") ? QWEN_TOKEN_PLAN_BASE_URL : QWEN_DASHSCOPE_BASE_URL;
}

export class OpenAiCompatProvider implements LlmProvider {
  readonly name: LlmProviderName;
  readonly model: string;
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly extraHeaders: Readonly<Record<string, string>>;
  private readonly label: string;

  constructor(config: OpenAiCompatConfig) {
    this.name = config.name;
    this.label = config.label ?? config.name;
    if (!config.apiKey) {
      throw new LlmError("auth", config.name, `${catalogProvider(config.name).envKey} is not set`);
    }
    this.apiKey = config.apiKey;
    this.model = config.model;
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.extraHeaders = config.extraHeaders ?? {};
  }

  async completeJson(
    prompt: CompleteJsonPrompt,
    opts: CompleteJsonOptions,
  ): Promise<CompleteJsonResult> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
      response_format: { type: "json_object" },
      temperature: opts.temperature,
      max_tokens: opts.maxTokens,
    };
    // See the file header: only Qwen has a thinking budget to switch off.
    if (this.name === "qwen") body.enable_thinking = false;

    const headers = { authorization: `Bearer ${this.apiKey}`, ...this.extraHeaders };

    const res = await postJsonWithRetry(
      `${this.baseUrl}/chat/completions`,
      body,
      headers,
      opts.timeoutMs,
      this.name,
    );
    const rawText = await res.text();

    if (!res.ok) {
      throw classifyError(rawText, res.status, this.name, this.label);
    }

    const json = safeJsonParse<ChatCompletionsSuccessBody>(rawText, this.name);
    const choice = json.choices?.[0];
    const text = choice?.message?.content;
    if (typeof text !== "string" || text.length === 0) {
      // A reasoning model that ran out of budget before answering:
      // `reasoning_content` is there, `content` is empty and the reason is
      // `length`. Naming it saves the next operator an hour on `invalid_json`.
      const reasoning = choice?.message?.reasoning_content;
      const truncated = choice?.finish_reason === "length";
      const reasoningOnly = typeof reasoning === "string" && reasoning.length > 0;
      if (truncated || reasoningOnly) {
        const reasoningTokens = json.usage?.completion_tokens_details?.reasoning_tokens;
        throw new LlmError(
          "truncated",
          this.name,
          truncated
            ? `${this.label} spent the ${opts.maxTokens}-token budget reasoning before answering` +
                (reasoningTokens === undefined ? "" : ` (${reasoningTokens} reasoning tokens)`) +
                "; raise maxTokens"
            : `${this.label} answered with reasoning content only; raise maxTokens`,
          { cause: { finish_reason: choice?.finish_reason, reasoning_tokens: reasoningTokens } },
        );
      }
      throw new LlmError(
        "invalid_json",
        this.name,
        `${this.label} response had no message content`,
        { cause: json },
      );
    }

    return {
      text,
      usage: {
        input: json.usage?.prompt_tokens ?? 0,
        output: json.usage?.completion_tokens ?? 0,
      },
      raw: json,
    };
  }
}

function classifyError(
  rawText: string,
  status: number,
  provider: LlmProviderName,
  label: string,
): LlmError {
  let error: ChatCompletionsErrorBody["error"];
  try {
    error = (JSON.parse(rawText) as ChatCompletionsErrorBody).error;
  } catch {
    // Body wasn't JSON: the status says enough.
  }
  return httpError(provider, label, status, error?.code ?? error?.type);
}
