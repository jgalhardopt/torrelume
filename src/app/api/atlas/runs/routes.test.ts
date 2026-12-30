// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN, atlasRequest, fakeHermes, jsonResponse, params, stubAtlasEnv } from "@/test/atlas";

const getAdminUser = vi.fn();
const getSessionUser = vi.fn();
vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getSessionUser }));

const { POST: STOP } = await import("./[runId]/stop/route");
const { POST: APPROVE } = await import("./[runId]/approval/route");

const stop = (runId: string, extra: Parameters<typeof atlasRequest>[1] = {}) =>
  STOP(
    atlasRequest(`/api/atlas/runs/${runId}/stop`, { method: "POST", ...extra }),
    params({ runId }),
  );
const approve = (runId: string, body: unknown, extra: Parameters<typeof atlasRequest>[1] = {}) =>
  APPROVE(
    atlasRequest(`/api/atlas/runs/${runId}/approval`, { method: "POST", body, ...extra }),
    params({ runId }),
  );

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

describe("POST /api/atlas/runs/{run_id}/stop", () => {
  it("forwards the stop", async () => {
    const { calls } = fakeHermes(() => jsonResponse({ ok: true }));
    const response = await stop("run_1");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /v1/runs/run_1/stop"]);
  });

  it("is idempotent when the run already ended (upstream 404)", async () => {
    fakeHermes(() => jsonResponse({}, 404));
    expect((await stop("run_1")).status).toBe(200);
  });

  it("401 / 403 / 422 before any upstream call", async () => {
    const { calls } = fakeHermes(() => jsonResponse({}));
    getAdminUser.mockResolvedValueOnce(null);
    getSessionUser.mockResolvedValueOnce(null);
    expect((await stop("run_1")).status).toBe(401);
    getAdminUser.mockResolvedValueOnce(null);
    expect((await stop("run_1")).status).toBe(403);
    for (const bad of ["..", "a%2Fb", "x".repeat(129)]) expect((await stop(bad)).status).toBe(422);
    expect(calls).toHaveLength(0);
  });

  it("503 when Hermes is down", async () => {
    fakeHermes(() => {
      throw new TypeError("fetch failed");
    });
    const response = await stop("run_1");
    expect(response.status).toBe(503);
    expect((await response.json()).error.message).toBe("Atlas offline.");
  });
});

describe("POST /api/atlas/runs/{run_id}/approval", () => {
  it("forwards once and deny, with the request id", async () => {
    const { calls } = fakeHermes(() => jsonResponse({ ok: true }));
    expect((await approve("run_1", { choice: "once", request_id: "req_1" })).status).toBe(200);
    expect((await approve("run_1", { choice: "deny" })).status).toBe(200);
    expect(calls.map((c) => c.body)).toEqual([
      { choice: "once", request_id: "req_1" },
      { choice: "deny" },
    ]);
    expect(calls[0]?.path).toBe("/v1/runs/run_1/approval");
  });

  it("refuses session, always, junk and unsafe ids with 422", async () => {
    const { calls } = fakeHermes(() => jsonResponse({ ok: true }));
    for (const body of [
      { choice: "session" },
      { choice: "always" },
      {},
      { choice: "once", request_id: "../x" },
    ]) {
      expect((await approve("run_1", body)).status).toBe(422);
    }
    expect((await approve("../x", { choice: "once" })).status).toBe(422);
    expect(calls).toHaveLength(0);
  });

  it("is admin-only, OTP-fresh and same-site", async () => {
    getAdminUser.mockResolvedValueOnce(null);
    getSessionUser.mockResolvedValueOnce(null);
    expect((await approve("run_1", { choice: "once" })).status).toBe(401);
    expect((await approve("run_1", { choice: "once" }, { otpAt: null })).status).toBe(401);
    // A sibling address counts too: the file store has one, and the cookies travel with it.
    for (const site of ["cross-site", "same-site"]) {
      expect(
        (await approve("run_1", { choice: "once" }, { headers: { "sec-fetch-site": site } }))
          .status,
        site,
      ).toBe(403);
    }
  });

  it("maps upstream 401 to 502 and an unknown run to 404", async () => {
    fakeHermes(() => jsonResponse({}, 401));
    const misconfigured = await approve("run_1", { choice: "deny" });
    expect(misconfigured.status).toBe(502);
    expect((await misconfigured.json()).error.message).toBe("Atlas mal configurado.");
    fakeHermes(() => jsonResponse({}, 404));
    expect((await approve("run_1", { choice: "deny" })).status).toBe(404);
  });
});
