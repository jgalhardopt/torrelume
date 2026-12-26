/**
 * `fetch`-only HTTP helper shared by the Gemini and DeepSeek adapters,
 * so neither needs an SDK. Handles the `AbortController` timeout
 * and the single 429/5xx retry with jitter; callers stay responsible for
 * classifying the final response's status/body into the right `LlmError`
 * kind, since each provider's error envelope is shaped differently.
 */
import { LlmError, type LlmProviderName } from "./types";

const jitterMs = (): number => 200 + Math.floor(Math.random() * 300);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const isRetryableStatus = (status: number): boolean => status === 429 || status >= 500;

/**
 * POSTs JSON with a `timeoutMs` `AbortController` deadline. Retries exactly
 * once, after a small random delay, when the first attempt returns HTTP 429
 * or 5xx. A request that never gets a response (abort, DNS/connection
 * failure) throws `LlmError('timeout', ...)` directly — it is not retried.
 */
export async function postJsonWithRetry(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  timeoutMs: number,
  provider: LlmProviderName,
): Promise<Response> {
  const attempt = async (): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new LlmError(
          "timeout",
          provider,
          `${provider} request timed out after ${timeoutMs}ms`,
          { cause: err },
        );
      }
      throw new LlmError("timeout", provider, `${provider} request failed before a response`, {
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  const first = await attempt();
  if (first.ok || !isRetryableStatus(first.status)) return first;
  await sleep(jitterMs());
  return attempt();
}

/**
 * A non-2xx answer as an `LlmError`. The provider's own sentence is not kept: it can quote the
 * prompt or part of the key, and the message is stored on the decision and logged. What names the
 * problem is the status and the provider's error code (`insufficient_quota`, `RESOURCE_EXHAUSTED`).
 */
export function httpError(
  provider: LlmProviderName,
  label: string,
  status: number,
  errorCode: unknown,
): LlmError {
  const code =
    typeof errorCode === "string" && /^[A-Za-z_]{1,48}$/.test(errorCode) ? ` (${errorCode})` : "";
  const kind = status === 401 || status === 403 ? "auth" : status === 429 ? "rate_limit" : "schema";
  return new LlmError(kind, provider, `${label} HTTP ${status}${code}`);
}

/** Parses a response body as JSON, wrapping a parse failure as `LlmError`. */
export function safeJsonParse<T>(rawText: string, provider: LlmProviderName): T {
  try {
    return JSON.parse(rawText) as T;
  } catch (err) {
    throw new LlmError("invalid_json", provider, `${provider} returned a non-JSON body`, {
      cause: err,
    });
  }
}
