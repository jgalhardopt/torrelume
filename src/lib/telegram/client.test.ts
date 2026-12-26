/**
 * @vitest-environment node
 *
 * The Telegram fallback is the last line of defence in the alert path,
 * so the contract under test is "never throws, always reports".
 */
import { describe, expect, it, vi } from "vitest";

import { escapeHtml, sendTelegramMessage } from "./client";

const okResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("escapeHtml", () => {
  it("escapes the three entities Telegram's HTML mode cares about", () => {
    expect(escapeHtml('<b>a & b</b> "c"')).toBe('&lt;b&gt;a &amp; b&lt;/b&gt; "c"');
  });
});

describe("sendTelegramMessage", () => {
  it("posts to the bot endpoint and returns the message id", async () => {
    const fetchMock = vi.fn(async () => okResponse({ ok: true, result: { message_id: 42 } }));

    const result = await sendTelegramMessage(
      { chatId: "123", text: "<b>oi</b>", parseMode: "HTML", disableNotification: true },
      { botToken: "bot-token", fetch: fetchMock as unknown as typeof fetch },
    );

    expect(result).toEqual({ ok: true, messageId: 42 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.telegram.org/botbot-token/sendMessage");
    expect(JSON.parse(String(init.body))).toMatchObject({
      chat_id: "123",
      text: "<b>oi</b>",
      parse_mode: "HTML",
      disable_notification: true,
    });
  });

  it("reports a 4xx with Telegram's description instead of throwing", async () => {
    const fetchMock = vi.fn(async () =>
      okResponse({ ok: false, description: "Bad Request: chat not found" }, 400),
    );

    const result = await sendTelegramMessage(
      { chatId: "123", text: "x" },
      { botToken: "t", fetch: fetchMock as unknown as typeof fetch },
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain("chat not found");
  });

  it("reports a 200 body with ok:false", async () => {
    const fetchMock = vi.fn(async () => okResponse({ ok: false, description: "blocked" }));
    const result = await sendTelegramMessage(
      { chatId: "123", text: "x" },
      { botToken: "t", fetch: fetchMock as unknown as typeof fetch },
    );
    expect(result).toEqual({ ok: false, error: "telegram: blocked" });
  });

  it("reports a timeout when the request is aborted", async () => {
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    );

    const result = await sendTelegramMessage(
      { chatId: "123", text: "x" },
      { botToken: "t", fetch: fetchMock as unknown as typeof fetch, timeoutMs: 5 },
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain("timed out");
  });

  it("reports a network failure", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const result = await sendTelegramMessage(
      { chatId: "123", text: "x" },
      { botToken: "t", fetch: fetchMock as unknown as typeof fetch },
    );
    expect(result).toEqual({ ok: false, error: "telegram: ECONNREFUSED" });
  });

  it("refuses to call the API without a token or a chat id", async () => {
    const fetchMock = vi.fn();
    expect(
      await sendTelegramMessage(
        { chatId: "123", text: "x" },
        { botToken: undefined, fetch: fetchMock as unknown as typeof fetch },
      ),
    ).toEqual({ ok: false, error: "TELEGRAM_BOT_TOKEN is not configured" });
    expect(
      await sendTelegramMessage(
        { chatId: "", text: "x" },
        { botToken: "t", fetch: fetchMock as unknown as typeof fetch },
      ),
    ).toEqual({ ok: false, error: "chat id is not configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("survives a non-JSON body", async () => {
    const fetchMock = vi.fn(async () => new Response("<html>502</html>", { status: 502 }));
    const result = await sendTelegramMessage(
      { chatId: "123", text: "x" },
      { botToken: "t", fetch: fetchMock as unknown as typeof fetch },
    );
    expect(result).toEqual({ ok: false, error: "telegram: HTTP 502" });
  });
});
