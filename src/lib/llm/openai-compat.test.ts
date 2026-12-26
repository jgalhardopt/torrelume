/** @vitest-environment node */
import { afterEach, describe, expect, it, vi } from "vitest";

import deepseekSuccess from "./fixtures/deepseek-success.json";
import {
  OPENROUTER_BASE_URL,
  OpenAiCompatProvider,
  QWEN_DASHSCOPE_BASE_URL,
  QWEN_TOKEN_PLAN_BASE_URL,
  openRouterHeaders,
  resolveQwenBaseUrl,
} from "./openai-compat";
import { LlmError } from "./types";

const OPTS = { maxTokens: 300, temperature: 0, timeoutMs: 5_000 };
const PROMPT = { system: "system prompt", user: "user prompt" };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("resolveQwenBaseUrl", () => {
  it("uses the Token Plan endpoint for an sk-sp- key", () => {
    expect(resolveQwenBaseUrl("sk-sp-123")).toBe(QWEN_TOKEN_PLAN_BASE_URL);
  });

  it("uses the international DashScope endpoint for any other key", () => {
    expect(resolveQwenBaseUrl("sk-ws-123")).toBe(QWEN_DASHSCOPE_BASE_URL);
  });

  it("prefers an explicit override and trims its trailing slash", () => {
    expect(resolveQwenBaseUrl("sk-sp-123", "https://example.test/v1/")).toBe(
      "https://example.test/v1",
    );
  });
});

describe("OpenAiCompatProvider", () => {
  it("throws auth naming the env var when no key is given", () => {
    expect(
      () =>
        new OpenAiCompatProvider({
          name: "openrouter",
          baseUrl: OPENROUTER_BASE_URL,
          apiKey: "",
          model: "google/gemini-3.6-flash",
        }),
    ).toThrow(LlmError);

    try {
      new OpenAiCompatProvider({
        name: "qwen",
        baseUrl: QWEN_DASHSCOPE_BASE_URL,
        apiKey: "",
        model: "qwen3.8-flash",
      });
      expect.unreachable();
    } catch (err) {
      expect((err as LlmError).kind).toBe("auth");
      expect((err as LlmError).message).toContain("QWEN_API_KEY");
    }
  });

  it("names this install to OpenRouter, or nobody when no address is configured", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.example.com/");
    expect(openRouterHeaders()).toEqual({
      "HTTP-Referer": "https://app.example.com",
      "X-Title": "Torrelume",
    });
    vi.stubEnv("APP_NAME", "Mapa ✦");
    expect(openRouterHeaders()).toEqual({ "HTTP-Referer": "https://app.example.com" });
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    expect(openRouterHeaders()).toEqual({});
  });

  it("posts /chat/completions with json_object mode and the vendor's extra headers", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.example.com");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, deepseekSuccess));
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OpenAiCompatProvider({
      name: "openrouter",
      baseUrl: OPENROUTER_BASE_URL,
      apiKey: "or-secret",
      model: "google/gemini-3.6-flash",
      extraHeaders: openRouterHeaders(),
    });
    const result = await provider.completeJson(PROMPT, OPTS);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer or-secret");
    expect(headers["HTTP-Referer"]).toBe("https://app.example.com");
    expect(headers["X-Title"]).toBe("Torrelume");

    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.model).toBe("google/gemini-3.6-flash");
    expect(body.max_tokens).toBe(300);
    // Only Qwen gets the thinking switch.
    expect(body.enable_thinking).toBeUndefined();

    expect(result.usage).toEqual({ input: 405, output: 55 });
  });

  it("names a refusal by status and code, never by the provider's own words", async () => {
    const message = "Prompt 'Cliente Tomas, fatura 42' rejected for key sk-abc…";
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(jsonResponse(402, { error: { message, code: "insufficient_quota" } })),
    );
    const provider = new OpenAiCompatProvider({
      name: "deepseek",
      label: "DeepSeek",
      baseUrl: "https://api.example.com",
      apiKey: "k",
      model: "m",
    });
    await expect(provider.completeJson(PROMPT, OPTS)).rejects.toMatchObject({
      kind: "schema",
      message: "DeepSeek HTTP 402 (insufficient_quota)",
    });

    // A "code" that is not a code is somebody's text again.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(401, { error: { message, code: message } })),
    );
    await expect(provider.completeJson(PROMPT, OPTS)).rejects.toMatchObject({
      kind: "auth",
      message: "DeepSeek HTTP 401",
    });
  });

  it("sends enable_thinking:false for qwen so the token budget buys JSON, not reasoning", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, deepseekSuccess));
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OpenAiCompatProvider({
      name: "qwen",
      baseUrl: QWEN_TOKEN_PLAN_BASE_URL,
      apiKey: "sk-sp-secret",
      model: "qwen3.8-flash",
    });
    await provider.completeJson(PROMPT, OPTS);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${QWEN_TOKEN_PLAN_BASE_URL}/chat/completions`);
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body.enable_thinking).toBe(false);
  });

  it("maps 401/429 and a non-JSON body to the right LlmError kinds", async () => {
    const provider = (): OpenAiCompatProvider =>
      new OpenAiCompatProvider({
        name: "openrouter",
        baseUrl: OPENROUTER_BASE_URL,
        apiKey: "or-secret",
        model: "google/gemini-3.6-flash",
      });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(401, { error: { message: "No auth credentials" } })),
    );
    await expect(provider().completeJson(PROMPT, OPTS)).rejects.toMatchObject({ kind: "auth" });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(429, { error: { message: "rate limited" } })),
    );
    await expect(provider().completeJson(PROMPT, OPTS)).rejects.toMatchObject({
      kind: "rate_limit",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("<html>502</html>", { status: 200 })),
    );
    await expect(provider().completeJson(PROMPT, OPTS)).rejects.toMatchObject({
      kind: "invalid_json",
    });
  });

  /**
   * `deepseek-flash` answers through `reasoning_content`; when
   * `max_tokens` runs out before the JSON, the 2xx body has empty `content` and
   * `finish_reason: "length"`. That must read as a budget problem, not as a
   * provider contract violation.
   */
  it("reports a reasoning model that exhausted the budget as truncated", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(200, {
          choices: [
            {
              message: { content: "", reasoning_content: "We need answer only JSON…" },
              finish_reason: "length",
            },
          ],
          usage: {
            prompt_tokens: 77,
            completion_tokens: 300,
            completion_tokens_details: { reasoning_tokens: 269 },
          },
        }),
      ),
    );

    const provider = new OpenAiCompatProvider({
      name: "deepseek",
      baseUrl: "https://api.deepseek.com",
      apiKey: "sk-secret",
      model: "deepseek-flash",
    });

    let failure: LlmError | null = null;
    try {
      await provider.completeJson(PROMPT, OPTS);
    } catch (err) {
      failure = err as LlmError;
    }

    expect(failure).toBeInstanceOf(LlmError);
    expect(failure?.kind).toBe("truncated");
    expect(failure?.message).toContain("269");
    expect(failure?.message).toContain("maxTokens");
  });

  it("reads the answer even when reasoning_content accompanies it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(200, {
          choices: [
            {
              message: { content: '{"ok":true}', reasoning_content: "thinking…" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 280 },
        }),
      ),
    );

    const provider = new OpenAiCompatProvider({
      name: "deepseek",
      baseUrl: "https://api.deepseek.com",
      apiKey: "sk-secret",
      model: "deepseek-flash",
    });

    await expect(provider.completeJson(PROMPT, OPTS)).resolves.toMatchObject({
      text: '{"ok":true}',
    });
  });

  it("throws timeout when the request is aborted", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new DOMException("The operation was aborted.", "AbortError")),
    );

    const provider = new OpenAiCompatProvider({
      name: "qwen",
      baseUrl: QWEN_DASHSCOPE_BASE_URL,
      apiKey: "sk-ws-secret",
      model: "qwen3.8-flash",
    });
    await expect(provider.completeJson(PROMPT, OPTS)).rejects.toMatchObject({ kind: "timeout" });
  });
});
