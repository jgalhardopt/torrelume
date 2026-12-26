/**
 * Gemini adapter — REST `generateContent` (`v1beta`), JSON mode via
 * `responseMimeType: "application/json"` + `responseSchema` matching
 * `atlasVerdictJsonSchema` (docs/02 §3). `fetch` only, no `@google/genai`
 * dependency.
 */
import { httpError, postJsonWithRetry, safeJsonParse } from "./http";
import { DEFAULT_GEMINI_MODEL } from "./models";
import {
  LlmError,
  type CompleteJsonOptions,
  type CompleteJsonPrompt,
  type CompleteJsonResult,
  type LlmProvider,
} from "./types";

/** Mirrors `atlasVerdictJsonSchema` in Gemini's `responseSchema` dialect. */
const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    verdict: { type: "STRING", enum: ["critical", "notify", "ignore"] },
    summary: { type: "STRING" },
    action: { type: "STRING" },
  },
  required: ["verdict", "summary", "action"],
} as const;

interface GeminiSuccessBody {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
}

interface GeminiErrorBody {
  error?: { status?: string };
}

export class GeminiProvider implements LlmProvider {
  readonly name = "gemini" as const;
  readonly model: string;
  private readonly apiKey: string;

  constructor(apiKey: string, model: string = DEFAULT_GEMINI_MODEL) {
    if (!apiKey) {
      throw new LlmError("auth", "gemini", "GEMINI_API_KEY is not set");
    }
    this.apiKey = apiKey;
    this.model = model;
  }

  async completeJson(
    prompt: CompleteJsonPrompt,
    opts: CompleteJsonOptions,
  ): Promise<CompleteJsonResult> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: prompt.system }] },
      contents: [{ role: "user", parts: [{ text: prompt.user }] }],
      generationConfig: {
        temperature: opts.temperature,
        maxOutputTokens: opts.maxTokens,
        responseMimeType: "application/json",
        responseSchema: RESPONSE_SCHEMA,
      },
    };
    // Never put the API key in the URL query string — it leaks into proxy,
    // access, and browser-history logs. Gemini also accepts it as a header.
    const headers = { "x-goog-api-key": this.apiKey };

    const res = await postJsonWithRetry(url, body, headers, opts.timeoutMs, this.name);
    const rawText = await res.text();

    if (!res.ok) {
      throw classifyError(rawText, res.status);
    }

    const json = safeJsonParse<GeminiSuccessBody>(rawText, this.name);
    const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof text !== "string" || text.length === 0) {
      throw new LlmError("invalid_json", this.name, "Gemini response had no text part", {
        cause: json,
      });
    }

    return {
      text,
      usage: {
        input: json.usageMetadata?.promptTokenCount ?? 0,
        output: json.usageMetadata?.candidatesTokenCount ?? 0,
      },
      raw: json,
    };
  }
}

function classifyError(rawText: string, status: number): LlmError {
  let error: GeminiErrorBody["error"];
  try {
    error = (JSON.parse(rawText) as GeminiErrorBody).error;
  } catch {
    // Body wasn't JSON (a proxy error page): the status says enough.
  }
  return httpError("gemini", "Gemini", status, error?.status);
}
