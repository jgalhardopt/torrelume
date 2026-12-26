/**
 * DeepSeek adapter — OpenAI-compatible `/chat/completions` with
 * `response_format: { type: "json_object" }` (docs/02 §3 JSON output).
 *
 * A thin subclass of `OpenAiCompatProvider`: the body,
 * the headers and the error mapping are the ones OpenRouter and Qwen need too,
 * so there is exactly one implementation of the dialect (ADR-0010).
 * The constructor takes `(apiKey, model?)`.
 */
import { DEFAULT_DEEPSEEK_MODEL } from "./models";
import { DEEPSEEK_BASE_URL, OpenAiCompatProvider } from "./openai-compat";

export class DeepseekProvider extends OpenAiCompatProvider {
  constructor(apiKey: string, model: string = DEFAULT_DEEPSEEK_MODEL) {
    super({
      name: "deepseek",
      baseUrl: DEEPSEEK_BASE_URL,
      apiKey,
      model,
      label: "DeepSeek",
    });
  }
}
