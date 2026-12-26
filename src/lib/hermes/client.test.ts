/**
 * @vitest-environment node
 *
 * `postKanbanAction` must sign exactly the way Hermes verifies it (docs/02 §1.4),
 * report `unconfigured`/`timeout`/non-2xx as data, and never throw. Same verification style as
 * `src/lib/atlas/alert.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HermesKanbanPayload } from "@/lib/contracts/hermes";
import { verifyHermesWebhook } from "@/lib/crypto/hmac";

import { TORRELUME_KANBAN_PATH, postKanbanAction } from "./client";

const payload: HermesKanbanPayload = {
  action: "create",
  task_id: "11111111-1111-4111-8111-111111111111",
  title: "Ship the ledger",
  description_md: "brief",
  priority: "high",
  deadline_at: null,
  project: null,
  repo: null,
  assignee_profile: "dev",
  max_runtime: "2h",
  skills: ["torrelume"],
  external_ref: null,
  callback: { ingest_url: "https://app.example.com/api/webhooks/ingest" },
};

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  process.env.HERMES_WEBHOOK_BASE_URL = "https://hermes.example.com";
  process.env.HERMES_WEBHOOK_SECRET_KANBAN = "kanban-secret";
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("postKanbanAction", () => {
  it("signs the raw body with HMAC V2 and posts to /webhooks/torrelume-kanban", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ status: "ignored", reason: "script" }), { status: 200 }),
    );

    const result = await postKanbanAction(payload, {
      fetch: fetchMock as unknown as typeof fetch,
      nowSeconds: () => 1_800_000_000,
    });

    expect(result).toMatchObject({
      ok: true,
      status: 200,
      body: { status: "ignored", reason: "script" },
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://hermes.example.com${TORRELUME_KANBAN_PATH}`);

    const headers = init.headers as Record<string, string>;
    expect(headers["X-Webhook-Timestamp"]).toBe("1800000000");
    expect(
      verifyHermesWebhook({
        rawBody: String(init.body),
        secret: "kanban-secret",
        timestamp: headers["X-Webhook-Timestamp"],
        signature: headers["X-Webhook-Signature-V2"],
        nowSeconds: 1_800_000_000,
      }),
    ).toEqual({ valid: true });
    expect(headers["X-Webhook-Signature"]).toBeUndefined();
  });

  it("reports a non-2xx as an http_error with its status", async () => {
    const fetchMock = vi.fn(async () => new Response("nope", { status: 502 }));

    const result = await postKanbanAction(payload, { fetch: fetchMock as unknown as typeof fetch });

    expect(result).toEqual({
      ok: false,
      code: "http_error",
      status: 502,
      error: "hermes: HTTP 502",
      body: "nope",
    });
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

    const result = await postKanbanAction(payload, {
      fetch: fetchMock as unknown as typeof fetch,
      timeoutMs: 5,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("timeout");
      expect(result.error).toContain("timed out");
    }
  });

  it("reports a network failure without throwing", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("dns lookup failed");
    });

    const result = await postKanbanAction(payload, { fetch: fetchMock as unknown as typeof fetch });

    expect(result).toEqual({
      ok: false,
      code: "network_error",
      error: "hermes: dns lookup failed",
    });
  });

  it("reports 'unconfigured' when HERMES_WEBHOOK_BASE_URL is missing, without calling fetch", async () => {
    delete process.env.HERMES_WEBHOOK_BASE_URL;
    const fetchMock = vi.fn();

    const result = await postKanbanAction(payload, { fetch: fetchMock as unknown as typeof fetch });

    expect(result).toEqual({
      ok: false,
      code: "unconfigured",
      error: "HERMES_WEBHOOK_BASE_URL is not configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports 'unconfigured' when HERMES_WEBHOOK_SECRET_KANBAN is missing, without calling fetch", async () => {
    delete process.env.HERMES_WEBHOOK_SECRET_KANBAN;
    const fetchMock = vi.fn();

    const result = await postKanbanAction(payload, { fetch: fetchMock as unknown as typeof fetch });

    expect(result).toEqual({
      ok: false,
      code: "unconfigured",
      error: "HERMES_WEBHOOK_SECRET_KANBAN is not configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
