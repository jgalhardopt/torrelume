// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN,
  ATLAS_KEY,
  atlasRequest,
  fakeHermes,
  jsonResponse,
  params,
  stubAtlasEnv,
} from "@/test/atlas";

const getAdminUser = vi.fn();
const getSessionUser = vi.fn();
vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getSessionUser }));

const { GET: LIST } = await import("./route");
const { GET: MESSAGES } = await import("./[id]/messages/route");
const { PATCH, DELETE } = await import("./[id]/route");

const SENTINEL = "SENTINEL_SECRET_system_prompt";

const list = (query = "", extra: Parameters<typeof atlasRequest>[1] = {}) =>
  LIST(atlasRequest(`/api/atlas/sessions${query}`, extra));
const messages = (id: string, query = "") =>
  MESSAGES(atlasRequest(`/api/atlas/sessions/${id}/messages${query}`), params({ id }));
const rename = (id: string, body: unknown, extra: Parameters<typeof atlasRequest>[1] = {}) =>
  PATCH(
    atlasRequest(`/api/atlas/sessions/${id}`, { method: "PATCH", body, ...extra }),
    params({ id }),
  );
const remove = (id: string, extra: Parameters<typeof atlasRequest>[1] = {}) =>
  DELETE(atlasRequest(`/api/atlas/sessions/${id}`, { method: "DELETE", ...extra }), params({ id }));

beforeEach(() => {
  stubAtlasEnv();
  getAdminUser.mockResolvedValue(ADMIN);
  getSessionUser.mockResolvedValue(ADMIN);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("admin gate on every sessions route", () => {
  it("401 / 403 / otp_required with no upstream call", async () => {
    const { calls } = fakeHermes(() => jsonResponse({}));
    const all = [
      () => list(),
      () => messages("api_1_a"),
      () => rename("api_1_a", { title: "x" }),
      () => remove("api_1_a"),
    ];
    for (const call of all) {
      getAdminUser.mockResolvedValueOnce(null);
      getSessionUser.mockResolvedValueOnce(null);
      expect((await call()).status).toBe(401);
      getAdminUser.mockResolvedValueOnce(null);
      expect((await call()).status).toBe(403);
    }
    expect((await list("", { otpAt: null })).status).toBe(401);
    expect((await remove("api_1_a", { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(
      403,
    );
    expect(calls).toHaveLength(0);
  });

  it("422 for unsafe ids and offsets", async () => {
    const { calls } = fakeHermes(() => jsonResponse({}));
    for (const bad of ["..", ".", "a%2F..%2Fb", "x".repeat(129), "a b"]) {
      expect((await messages(bad)).status).toBe(422);
      expect((await rename(bad, { title: "x" })).status).toBe(422);
      expect((await remove(bad)).status).toBe(422);
    }
    for (const offset of ["-1", "abc", "1.5", "9999999"]) {
      expect((await list(`?offset=${offset}`)).status).toBe(422);
    }
    expect(calls).toHaveLength(0);
  });
});

describe("GET /api/atlas/sessions", () => {
  it("lists only torrelume sessions, mapped to the DTO, with upstream paging", async () => {
    const { calls } = fakeHermes(() =>
      jsonResponse({
        object: "list",
        data: [
          {
            id: "api_1700000001_a1b2c3d4",
            title: "torrelume · 7 dez 2026, 23:10",
            source: "api_server",
            started_at: 1796685309,
            message_count: 2,
            system_prompt: SENTINEL,
          },
          { id: "api_2", title: "Outro cliente", source: "api_server" },
          { id: "tg_1", title: "torrelume · fake", source: "telegram" },
        ],
        limit: 50,
        offset: 50,
        has_more: true,
      }),
    );
    const response = await list("?offset=50");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toEqual({
      sessions: [
        {
          id: "api_1700000001_a1b2c3d4",
          title: "7 dez 2026, 23:10",
          created_at: "2026-12-07T23:15:09.000Z",
          updated_at: null,
          message_count: 2,
        },
      ],
      has_more: true,
      next_offset: 53,
    });
    expect(JSON.stringify(body)).not.toContain(SENTINEL);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      limit: "50",
      offset: "50",
      source: "api_server",
    });
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${ATLAS_KEY}`);
  });

  it("ends paging when upstream has no more (or returns nothing)", async () => {
    fakeHermes(() => jsonResponse({ data: [], has_more: true }));
    expect(await (await list()).json()).toEqual({
      sessions: [],
      has_more: false,
      next_offset: null,
    });
  });

  it("maps upstream failures", async () => {
    fakeHermes(() => jsonResponse({ error: SENTINEL }, 401));
    const misconfigured = await list();
    expect(misconfigured.status).toBe(502);
    expect(JSON.stringify(await misconfigured.json())).not.toContain(SENTINEL);
    fakeHermes(() => {
      throw new TypeError("ECONNREFUSED");
    });
    expect((await list()).status).toBe(503);
  });
});

describe("GET /api/atlas/sessions/{id}/messages", () => {
  it("returns user and assistant text only", async () => {
    const { calls } = fakeHermes(() =>
      jsonResponse({
        data: [
          { id: 1, role: "user", content: "Olá", timestamp: 1796685309 },
          { id: 2, role: "assistant", content: null, tool_calls: [{ args: SENTINEL }] },
          { id: 3, role: "tool", content: SENTINEL },
          { id: 4, role: "assistant", content: "Bom dia." },
        ],
        has_more: false,
      }),
    );
    const response = await messages("api_1_a");
    const body = await response.json();
    expect(body).toEqual({
      messages: [
        { id: "1", role: "user", content: "Olá", created_at: "2026-12-07T23:15:09.000Z" },
        { id: "4", role: "assistant", content: "Bom dia.", created_at: null },
      ],
      has_more: false,
      next_offset: null,
    });
    expect(JSON.stringify(body)).not.toContain(SENTINEL);
    expect(calls[0]!.path).toBe("/api/sessions/api_1_a/messages");
    expect(calls[0]!.url.searchParams.get("limit")).toBe("200");
  });

  it("404 for an unknown session", async () => {
    fakeHermes(() => jsonResponse({}, 404));
    const response = await messages("api_9_z");
    expect(response.status).toBe(404);
    expect((await response.json()).error).toEqual({
      code: "not_found",
      message: "Conversa não encontrada.",
    });
  });
});

describe("PATCH /api/atlas/sessions/{id}", () => {
  it("keeps the torrelume prefix upstream and answers without it", async () => {
    const { calls } = fakeHermes(() =>
      jsonResponse({
        session: { id: "api_1_a", title: "torrelume · Plano da semana", source: "api_server" },
      }),
    );
    const response = await rename("api_1_a", { title: "  Plano da semana  " });
    expect(response.status).toBe(200);
    expect((await response.json()).session).toMatchObject({
      id: "api_1_a",
      title: "Plano da semana",
    });
    expect(calls[0]).toMatchObject({ method: "PATCH", path: "/api/sessions/api_1_a" });
    expect(calls[0]!.body).toEqual({ title: "torrelume · Plano da semana" });
  });

  it("does not double the prefix and copes with a bare upstream answer", async () => {
    const { calls } = fakeHermes(() => new Response("OK", { status: 200 }));
    const response = await rename("api_1_a", { title: "torrelume · Já tinha" });
    expect(await response.json()).toEqual({
      session: {
        id: "api_1_a",
        title: "Já tinha",
        created_at: null,
        updated_at: null,
        message_count: null,
      },
    });
    expect(calls[0]!.body).toEqual({ title: "torrelume · Já tinha" });
  });

  it("422 for empty or long titles", async () => {
    fakeHermes(() => jsonResponse({}));
    for (const body of [{}, { title: "" }, { title: "   " }, { title: "x".repeat(121) }]) {
      expect((await rename("api_1_a", body)).status).toBe(422);
    }
  });
});

describe("DELETE /api/atlas/sessions/{id}", () => {
  it("deletes upstream", async () => {
    const { calls } = fakeHermes(() => jsonResponse({ ok: true, deleted: "api_1_a" }));
    const response = await remove("api_1_a");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(calls[0]).toMatchObject({ method: "DELETE", path: "/api/sessions/api_1_a" });
  });

  it("404 when it is already gone, 503 when Hermes is down", async () => {
    fakeHermes(() => jsonResponse({}, 404));
    expect((await remove("api_1_a")).status).toBe(404);
    fakeHermes(() => jsonResponse({}, 502));
    expect((await remove("api_1_a")).status).toBe(503);
  });
});
