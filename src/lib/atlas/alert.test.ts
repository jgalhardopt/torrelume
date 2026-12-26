/**
 * @vitest-environment node
 *
 * The Hermes hand-off must be signed exactly the way Hermes verifies
 * it (docs/02 §1.4) and must never throw: Telegram is the next step.
 */
import { describe, expect, it, vi } from "vitest";

import type { AtlasAlertPayload } from "@/lib/contracts/hermes";
import { verifyHermesWebhook } from "@/lib/crypto/hmac";

import { sendHermesAlert, taskDeepLink } from "./alert";

const payload: AtlasAlertPayload = {
  task_id: "11111111-1111-4111-8111-111111111111",
  title: "Aprovar deploy",
  summary: "Agente bloqueado à espera de aprovação.",
  action: "Aprovar ou rejeitar",
  priority: "urgent",
  is_ai_blocker: true,
  project: "torrelume",
  deadline_at: "2026-09-17T08:00:00.000Z",
  url: "https://app.example.com/?task=11111111-1111-4111-8111-111111111111",
};

describe("sendHermesAlert", () => {
  it("signs the raw body with HMAC V2 and posts to /webhooks/atlas-alert", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));

    const result = await sendHermesAlert(payload, {
      baseUrl: "https://hermes.example.com/",
      secret: "alert-secret",
      fetch: fetchMock as unknown as typeof fetch,
      nowSeconds: () => 1_800_000_000,
    });

    expect(result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://hermes.example.com/webhooks/atlas-alert");

    const headers = init.headers as Record<string, string>;
    expect(headers["X-Webhook-Timestamp"]).toBe("1800000000");
    expect(
      verifyHermesWebhook({
        rawBody: String(init.body),
        secret: "alert-secret",
        timestamp: headers["X-Webhook-Timestamp"],
        signature: headers["X-Webhook-Signature-V2"],
        nowSeconds: 1_800_000_000,
      }),
    ).toEqual({ valid: true });
    // The legacy replayable header is never sent (docs/02 §1.4).
    expect(headers["X-Webhook-Signature"]).toBeUndefined();
  });

  it("reports a non-2xx with its status", async () => {
    const fetchMock = vi.fn(async () => new Response("nope", { status: 502 }));
    const result = await sendHermesAlert(payload, {
      baseUrl: "https://hermes.example.com",
      secret: "s",
      fetch: fetchMock as unknown as typeof fetch,
    });
    expect(result).toEqual({ ok: false, status: 502, error: "hermes: HTTP 502" });
  });

  it("reports a timeout instead of throwing", async () => {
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

    const result = await sendHermesAlert(payload, {
      baseUrl: "https://hermes.example.com",
      secret: "s",
      fetch: fetchMock as unknown as typeof fetch,
      timeoutMs: 5,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("timed out");
  });

  it("refuses to call without a base url or secret", async () => {
    const fetchMock = vi.fn();
    expect(
      await sendHermesAlert(payload, {
        baseUrl: undefined,
        secret: "s",
        fetch: fetchMock as unknown as typeof fetch,
      }),
    ).toMatchObject({ ok: false });
    expect(
      await sendHermesAlert(payload, {
        baseUrl: "https://x",
        secret: undefined,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    ).toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("taskDeepLink", () => {
  it("builds ?project=<id>&task=<id>", () => {
    expect(taskDeepLink("https://app.example.com/", "t1", "p1")).toBe(
      "https://app.example.com/?project=p1&task=t1",
    );
  });

  it("omits the project for an inbox task", () => {
    expect(taskDeepLink("https://app.example.com", "t1", null)).toBe(
      "https://app.example.com/?task=t1",
    );
  });
});
