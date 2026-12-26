import { afterEach, describe, expect, it, vi } from "vitest";

import geminiFenced from "./fixtures/gemini-fenced.json";
import geminiSuccess from "./fixtures/gemini-success.json";
import { GeminiProvider } from "./gemini";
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

describe("GeminiProvider", () => {
  it("throws auth if constructed without an API key", () => {
    expect(() => new GeminiProvider("")).toThrow(LlmError);
  });

  it("sends the API key as a header, never in the URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, geminiSuccess));
    vi.stubGlobal("fetch", fetchMock);

    const provider = new GeminiProvider("secret-key", "gemini-3.5-flash");
    await provider.completeJson(PROMPT, OPTS);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain("secret-key");
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent",
    );
    const headers = init.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("secret-key");
  });

  it("parses a successful response into text + usage", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, geminiSuccess)));

    const provider = new GeminiProvider("key");
    const result = await provider.completeJson(PROMPT, OPTS);

    expect(result.text).toContain('"verdict":"critical"');
    expect(result.usage).toEqual({ input: 412, output: 58 });
  });

  it("parses a fenced-JSON response the same way (adapter relays raw text)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, geminiFenced)));

    const provider = new GeminiProvider("key");
    const result = await provider.completeJson(PROMPT, OPTS);

    expect(result.text.trim().startsWith("```json")).toBe(true);
  });

  it("throws kind=auth on 401", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(401, {
          error: { code: 401, message: "API key not valid", status: "UNAUTHENTICATED" },
        }),
      ),
    );

    const provider = new GeminiProvider("bad-key");
    await expect(provider.completeJson(PROMPT, OPTS)).rejects.toMatchObject({
      name: "LlmError",
      kind: "auth",
    });
  });

  it("retries once on 429 then succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: { message: "rate limited" } }))
      .mockResolvedValueOnce(jsonResponse(200, geminiSuccess));
    vi.stubGlobal("fetch", fetchMock);

    const provider = new GeminiProvider("key");
    const result = await provider.completeJson(PROMPT, OPTS);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.usage).toEqual({ input: 412, output: 58 });
  });

  it("throws kind=rate_limit when 429 persists past the single retry", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(429, { error: { message: "still limited" } })),
    );

    const provider = new GeminiProvider("key");
    await expect(provider.completeJson(PROMPT, OPTS)).rejects.toMatchObject({
      name: "LlmError",
      kind: "rate_limit",
    });
  });

  it("throws kind=timeout when the request is aborted", async () => {
    const abortError = new DOMException("The operation was aborted.", "AbortError");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abortError));

    const provider = new GeminiProvider("key");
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

    const provider = new GeminiProvider("key");
    await expect(provider.completeJson(PROMPT, OPTS)).rejects.toMatchObject({
      name: "LlmError",
      kind: "invalid_json",
    });
  });
});
