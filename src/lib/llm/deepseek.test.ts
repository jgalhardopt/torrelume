import { afterEach, describe, expect, it, vi } from "vitest";

import deepseekFenced from "./fixtures/deepseek-fenced.json";
import deepseekSuccess from "./fixtures/deepseek-success.json";
import { DeepseekProvider } from "./deepseek";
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("DeepseekProvider", () => {
  it("throws auth if constructed without an API key", () => {
    expect(() => new DeepseekProvider("")).toThrow(LlmError);
  });

  it("posts to the OpenAI-compatible endpoint with a Bearer token", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, deepseekSuccess));
    vi.stubGlobal("fetch", fetchMock);

    const provider = new DeepseekProvider("secret-key", "deepseek-flash");
    await provider.completeJson(PROMPT, OPTS);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.deepseek.com/chat/completions");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer secret-key");
    const body = JSON.parse(init.body as string) as { response_format: { type: string } };
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  it("parses a successful response into text + usage", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, deepseekSuccess)));

    const provider = new DeepseekProvider("key");
    const result = await provider.completeJson(PROMPT, OPTS);

    expect(result.text).toContain('"verdict":"critical"');
    expect(result.usage).toEqual({ input: 405, output: 55 });
  });

  it("parses a fenced-JSON response the same way (adapter relays raw text)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, deepseekFenced)));

    const provider = new DeepseekProvider("key");
    const result = await provider.completeJson(PROMPT, OPTS);

    expect(result.text.trim().startsWith("```json")).toBe(true);
  });

  it("throws kind=auth on 401", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(401, {
          error: { message: "Authentication Fails", type: "authentication_error" },
        }),
      ),
    );

    const provider = new DeepseekProvider("bad-key");
    await expect(provider.completeJson(PROMPT, OPTS)).rejects.toMatchObject({
      name: "LlmError",
      kind: "auth",
    });
  });

  it("retries once on a 500 then succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(500, { error: { message: "server error" } }))
      .mockResolvedValueOnce(jsonResponse(200, deepseekSuccess));
    vi.stubGlobal("fetch", fetchMock);

    const provider = new DeepseekProvider("key");
    const result = await provider.completeJson(PROMPT, OPTS);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.usage).toEqual({ input: 405, output: 55 });
  });

  it("throws kind=rate_limit when 429 persists past the single retry", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(429, { error: { message: "rate limit reached" } })),
    );

    const provider = new DeepseekProvider("key");
    await expect(provider.completeJson(PROMPT, OPTS)).rejects.toMatchObject({
      name: "LlmError",
      kind: "rate_limit",
    });
  });

  it("throws kind=timeout when the request is aborted", async () => {
    const abortError = new DOMException("The operation was aborted.", "AbortError");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abortError));

    const provider = new DeepseekProvider("key");
    await expect(provider.completeJson(PROMPT, OPTS)).rejects.toMatchObject({
      name: "LlmError",
      kind: "timeout",
    });
  });

  it("throws kind=invalid_json when the HTTP body itself isn't JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("<html>502 Bad Gateway</html>", { status: 200 })),
    );

    const provider = new DeepseekProvider("key");
    await expect(provider.completeJson(PROMPT, OPTS)).rejects.toMatchObject({
      name: "LlmError",
      kind: "invalid_json",
    });
  });
});
