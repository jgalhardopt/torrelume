// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AtlasMisconfigured,
  AtlasNotFound,
  AtlasOffline,
  AtlasRejected,
  answerAtlasApproval,
  atlasFetch,
  createAtlasSession,
  deleteAtlasSession,
  getAtlasMessages,
  listAtlasSessions,
  openAtlasChatStream,
  readAtlasConfig,
  renameAtlasSession,
  stopAtlasRun,
  type AtlasConfig,
} from "./client";

const KEY = "k".repeat(64);
const CONFIG: AtlasConfig = {
  baseUrl: "http://atlas.test:8642",
  apiKey: KEY,
  chatTimeoutMs: 300_000,
};

type Call = { url: string; init: RequestInit };

function mockFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return respond(call);
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const headerOf = (call: Call, name: string) => new Headers(call.init.headers).get(name);

afterEach(() => {
  vi.useRealTimers();
});

describe("readAtlasConfig", () => {
  it("reads url, key, timeout default and optional session key", () => {
    expect(
      readAtlasConfig({ ATLAS_API_URL: "http://192.0.2.10:8642/", ATLAS_API_KEY: KEY }),
    ).toEqual({
      baseUrl: "http://192.0.2.10:8642",
      apiKey: KEY,
      chatTimeoutMs: 300_000,
    });
    expect(
      readAtlasConfig({
        ATLAS_API_URL: "http://h:1",
        ATLAS_API_KEY: KEY,
        ATLAS_CHAT_TIMEOUT_MS: "60000",
        ATLAS_SESSION_KEY: "torrelume-admin",
      }),
    ).toMatchObject({ chatTimeoutMs: 60_000, sessionKey: "torrelume-admin" });
  });

  it("falls back to the default timeout for nonsense", () => {
    for (const value of ["abc", "5", "-1", "99999999999"]) {
      expect(
        readAtlasConfig({
          ATLAS_API_URL: "http://h:1",
          ATLAS_API_KEY: KEY,
          ATLAS_CHAT_TIMEOUT_MS: value,
        }).chatTimeoutMs,
      ).toBe(300_000);
    }
  });

  it("throws AtlasMisconfigured for missing or bad env, without echoing values", () => {
    expect(() => readAtlasConfig({ ATLAS_API_KEY: KEY })).toThrow(AtlasMisconfigured);
    expect(() => readAtlasConfig({ ATLAS_API_URL: "http://h:1" })).toThrow(AtlasMisconfigured);
    expect(() => readAtlasConfig({ ATLAS_API_URL: "not a url", ATLAS_API_KEY: KEY })).toThrow(
      /not a URL/,
    );
    expect(() => readAtlasConfig({ ATLAS_API_URL: "ftp://h", ATLAS_API_KEY: KEY })).toThrow(
      AtlasMisconfigured,
    );
    try {
      readAtlasConfig({ ATLAS_API_URL: "nope", ATLAS_API_KEY: KEY });
    } catch (error) {
      expect(String(error)).not.toContain(KEY);
    }
  });
});

describe("atlasFetch", () => {
  it("adds the bearer key and returns a 2xx response", async () => {
    const { fetch, calls } = mockFetch(() => json({ ok: true }));
    const response = await atlasFetch("/api/sessions", {}, { fetch, config: CONFIG });
    expect(response.status).toBe(200);
    expect(calls[0]?.url).toBe("http://atlas.test:8642/api/sessions");
    expect(headerOf(calls[0]!, "authorization")).toBe(`Bearer ${KEY}`);
  });

  it("does not let a caller header replace the key", async () => {
    const { fetch, calls } = mockFetch(() => json({}));
    await atlasFetch(
      "/x",
      { headers: { authorization: "Bearer other" } },
      { fetch, config: CONFIG },
    );
    expect(headerOf(calls[0]!, "authorization")).toBe(`Bearer ${KEY}`);
  });

  it.each([
    [401, AtlasMisconfigured],
    [403, AtlasMisconfigured],
    [404, AtlasNotFound],
    [409, AtlasRejected],
    [422, AtlasRejected],
    [500, AtlasOffline],
    [502, AtlasOffline],
    [503, AtlasOffline],
  ])("maps HTTP %i to %o, without the upstream text or the key", async (status, type) => {
    const { fetch } = mockFetch(() =>
      json({ error: { code: "gateway_auth_failed", message: "SECRET_UPSTREAM" } }, status),
    );
    const error = await atlasFetch("/x", {}, { fetch, config: CONFIG }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(type);
    expect(String(error)).not.toContain("SECRET_UPSTREAM");
    expect(String(error)).not.toContain(KEY);
    expect((error as { status?: number }).status).toBe(status);
  });

  it("maps a refused connection to AtlasOffline without the cause", async () => {
    const { fetch } = mockFetch(() => {
      throw new TypeError("fetch failed: connect ECONNREFUSED 192.0.2.10:8642");
    });
    const error = await atlasFetch("/x", {}, { fetch, config: CONFIG }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AtlasOffline);
    expect(String(error)).not.toContain("192.0.2");
  });

  it("gives up on the headers after the connect timeout", async () => {
    const { fetch } = mockFetch(
      ({ init }) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const error = await atlasFetch("/x", { connectTimeoutMs: 20 }, { fetch, config: CONFIG }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(AtlasOffline);
    expect((error as Error).message).toMatch(/timed out/);
  });

  it("stops the connect timer once the headers arrive (a long stream is not cut)", async () => {
    let signal: AbortSignal | undefined;
    const { fetch } = mockFetch(({ init }) => {
      signal = init.signal ?? undefined;
      return new Response(new ReadableStream());
    });
    await atlasFetch("/x", { connectTimeoutMs: 10 }, { fetch, config: CONFIG });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(signal?.aborted).toBe(false);
  });

  it("rethrows the caller's own abort untouched", async () => {
    const controller = new AbortController();
    const { fetch } = mockFetch(({ init }) => {
      controller.abort();
      throw init.signal?.reason;
    });
    const error = await atlasFetch(
      "/x",
      { signal: controller.signal },
      { fetch, config: CONFIG },
    ).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(AtlasOffline);
    expect((error as Error).name).toBe("AbortError");
  });

  it("refuses a path without a leading slash", async () => {
    const { fetch } = mockFetch(() => json({}));
    await expect(atlasFetch("api", {}, { fetch, config: CONFIG })).rejects.toThrow();
  });

  it("reads env when no config is injected, and fails closed without it", async () => {
    const { fetch, calls } = mockFetch(() => json({}));
    vi.stubEnv("ATLAS_API_URL", "");
    vi.stubEnv("ATLAS_API_KEY", "");
    await expect(atlasFetch("/x", {}, { fetch })).rejects.toBeInstanceOf(AtlasMisconfigured);
    expect(calls).toHaveLength(0);
    vi.unstubAllEnvs();
  });
});

describe("endpoints", () => {
  it("createAtlasSession posts source api_server and the torrelume prefix", async () => {
    const { fetch, calls } = mockFetch(() =>
      json(
        {
          object: "hermes.session",
          session: { id: "api_1_a", title: "torrelume · 7 dez", source: "api_server" },
        },
        201,
      ),
    );
    const session = await createAtlasSession("7 dez", { fetch, config: CONFIG });
    expect(session.id).toBe("api_1_a");
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      title: "torrelume · 7 dez",
      source: "api_server",
    });
  });

  it("createAtlasSession accepts a bare session and rejects garbage", async () => {
    const bare = mockFetch(() => json({ id: "api_2_b" }, 201));
    expect((await createAtlasSession("x", { fetch: bare.fetch, config: CONFIG })).id).toBe(
      "api_2_b",
    );
    const junk = mockFetch(() => json({ nope: true }, 201));
    await expect(
      createAtlasSession("x", { fetch: junk.fetch, config: CONFIG }),
    ).rejects.toBeInstanceOf(AtlasOffline);
  });

  it("createAtlasSession survives an unprobed field type in the create response", async () => {
    const odd = mockFetch(() =>
      json(
        {
          object: "hermes.session",
          session: { id: "api_3_c", title: "torrelume · x", started_at: "2026-12-07T22:00:00Z" },
        },
        201,
      ),
    );
    expect(await createAtlasSession("x", { fetch: odd.fetch, config: CONFIG })).toEqual({
      id: "api_3_c",
      title: "torrelume · x",
    });
  });

  it("listAtlasSessions filters by source upstream and reads `data`", async () => {
    const { fetch, calls } = mockFetch(() =>
      json({ data: [{ id: "a" }], limit: 50, offset: 0, has_more: true }),
    );
    const page = await listAtlasSessions({ limit: 50, offset: 100 }, { fetch, config: CONFIG });
    expect(page).toEqual({ items: [{ id: "a" }], hasMore: true });
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/api/sessions");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: "50",
      offset: "100",
      source: "api_server",
    });

    const guessed = mockFetch(() => json({ sessions: [] }));
    await expect(
      listAtlasSessions({ limit: 50, offset: 0 }, { fetch: guessed.fetch, config: CONFIG }),
    ).rejects.toThrow();
  });

  it("getAtlasMessages encodes the id in the path", async () => {
    const { fetch, calls } = mockFetch(() => json({ data: [], has_more: false }));
    await getAtlasMessages("api_1:x", { limit: 200, offset: 0 }, { fetch, config: CONFIG });
    expect(calls[0]?.url).toContain(
      "/api/sessions/api_1%3Ax/messages?limit=200&offset=0&order=latest",
    );
  });

  it("renameAtlasSession sends the prefixed title once; deleteAtlasSession sends DELETE", async () => {
    const { fetch, calls } = mockFetch(({ init }) =>
      init.method === "PATCH"
        ? json({ session: { id: "s1", title: "torrelume · Novo" } })
        : json({ ok: true }),
    );
    const renamed = await renameAtlasSession("s1", "torrelume · Novo", { fetch, config: CONFIG });
    expect(renamed?.title).toBe("torrelume · Novo");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ title: "torrelume · Novo" });
    await deleteAtlasSession("s1", { fetch, config: CONFIG });
    expect(calls[1]?.init.method).toBe("DELETE");
    expect(calls[1]?.url).toBe("http://atlas.test:8642/api/sessions/s1");
  });

  it("openAtlasChatStream posts the message, asks for SSE and sends the session key", async () => {
    const { fetch, calls } = mockFetch(() => new Response("event: x\ndata: {}\n\n"));
    const body = await openAtlasChatStream(
      "s1",
      "olá",
      {},
      { fetch, config: { ...CONFIG, sessionKey: "torrelume-admin" } },
    );
    expect(body).toBeInstanceOf(ReadableStream);
    expect(calls[0]?.url).toBe("http://atlas.test:8642/api/sessions/s1/chat/stream");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ message: "olá" });
    expect(headerOf(calls[0]!, "accept")).toBe("text/event-stream");
    expect(headerOf(calls[0]!, "x-hermes-session-key")).toBe("torrelume-admin");
  });

  it("stopAtlasRun and answerAtlasApproval hit /v1/runs", async () => {
    const { fetch, calls } = mockFetch(() => json({ ok: true }));
    await stopAtlasRun("run_1", { fetch, config: CONFIG });
    await answerAtlasApproval(
      "run_1",
      { choice: "once", request_id: "req_1" },
      { fetch, config: CONFIG },
    );
    await answerAtlasApproval("run_1", { choice: "deny" }, { fetch, config: CONFIG });
    expect(calls.map((c) => c.url)).toEqual([
      "http://atlas.test:8642/v1/runs/run_1/stop",
      "http://atlas.test:8642/v1/runs/run_1/approval",
      "http://atlas.test:8642/v1/runs/run_1/approval",
    ]);
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
      choice: "once",
      request_id: "req_1",
    });
    expect(JSON.parse(String(calls[2]?.init.body))).toEqual({ choice: "deny" });
  });

  it("treats a 2xx with invalid JSON as offline", async () => {
    const { fetch } = mockFetch(() => new Response("<html>", { status: 200 }));
    await expect(
      listAtlasSessions({ limit: 50, offset: 0 }, { fetch, config: CONFIG }),
    ).rejects.toBeInstanceOf(AtlasOffline);
  });
});
