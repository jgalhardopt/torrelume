// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read loose JSON answers */
/**
 * `POST /api/atlas/call/token` (docs/02 §11.1): the order of the checks ("Parar tudo" →
 * call_active → month → day → call), the Lisbon clock, the row written before the mint, a failed
 * mint ending the call, re-mints, the rate limit, and what the mint is asked for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetRateLimit } from "@/lib/ratelimit";
import { ADMIN, callRequest, makeDeps, type TestDeps } from "@/test/voice";

const getAdminUser = vi.fn();
const getSessionUser = vi.fn();
vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getSessionUser }));
const { handleToken } = await import("./service");

let deps: TestDeps;
/** The server clock of these tests: a fixed winter day, so no limit depends on today's date. */
let clock: Date;
const depsAt = (overrides: Parameters<typeof makeDeps>[0] = {}): TestDeps =>
  makeDeps({ now: () => clock, ...overrides });
const mint = (body: unknown = {}) =>
  handleToken(deps, callRequest("/api/atlas/call/token", { body })).then((h) => h.response);

beforeEach(() => {
  resetRateLimit();
  clock = new Date("2026-12-11T15:00:00.000Z");
  deps = depsAt();
  getAdminUser.mockResolvedValue(ADMIN);
  getSessionUser.mockResolvedValue(ADMIN);
});
afterEach(() => vi.clearAllMocks());

describe("new call", () => {
  it("writes the row first, mints with the call end + 5 min, answers CallToken", async () => {
    const r = await mint();
    expect(r.status).toBe(200);
    const body = await r.json();
    const call = deps.store.calls.get(body.call_id)!;
    expect(call.max_seconds).toBe(30 * 60);
    expect(body.limits).toMatchObject({ call_minutes: 30, day_minutes: 120, month_eur: 30 });
    expect(body.limits.day_seconds_left).toBe(90 * 60);
    expect(body.limits.month_eur_left).toBeCloseTo(30 - 0.9, 2);
    const endsAt = Date.parse(call.started_at) + 30 * 60_000;
    expect(body.limits.call_ends_at).toBe(new Date(endsAt).toISOString());
    expect(deps.mints[0]!.expiresAt.getTime()).toBe(endsAt + 5 * 60_000);
  });

  it("locks the A2 settings in the setup it mints (nothing from the browser)", async () => {
    await mint();
    const setup = deps.mints[0]!.setup as Record<string, any>;
    expect(setup.model).toBe("models/gemini-4-live");
    expect(setup.generationConfig.speechConfig).toEqual({
      voiceConfig: { prebuiltVoiceConfig: { voiceName: "pt-pt-techagent-8" } },
      languageCode: "pt-PT",
    });
    expect(setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs).toBe(500);
    expect(setup.historyConfig).toEqual({ initialHistoryInClientContent: true });
    expect(setup.inputAudioTranscription.customVocabulary).toEqual(
      expect.arrayContaining(["Torrelume", "Atlas", "Casa Azul", "Quillfern Press"]),
    );
    expect(setup.outputAudioTranscription).toEqual({});
    expect(setup.sessionResumption).toEqual({});
    expect(setup.contextWindowCompression.triggerTokens).toBeGreaterThanOrEqual(32_000);
    const instruction = setup.systemInstruction.parts[0].text as string;
    expect(instruction).toContain("português de Portugal");
    expect(instruction).toContain("Casa Azul (casa-azul)");
    expect(instruction).not.toContain("Tens 1 aprovação"); // the briefing is a read tool (A2)
    const names = setup.tools[0].functionDeclarations.map((d: { name: string }) => d.name);
    expect(names).toContain("criar_contacto");
    expect(names).toHaveLength(26); // 6 read, 15 write, 3 decisions, 2 hand-offs
  });

  it("503 voice_offline while 'Parar tudo' holds, before anything else", async () => {
    deps.store.stopped = true;
    const r = await mint();
    expect(r.status).toBe(503);
    expect((await r.json()).error).toMatchObject({
      code: "voice_offline",
      message: "Voz indisponível. Tenta mais tarde.",
    });
    expect(deps.store.calls.size).toBe(0);
    expect(deps.mints).toHaveLength(0);
  });

  it("502 voice_misconfigured without GEMINI_VOICE_API_KEY (no row written)", async () => {
    deps = depsAt({ config: { apiKey: null } });
    const r = await mint();
    expect(r.status).toBe(502);
    expect((await r.json()).error.code).toBe("voice_misconfigured");
    expect(deps.store.calls.size).toBe(0);
  });

  it("409 call_active with the open call's id", async () => {
    const first = await (await mint()).json();
    const r = await mint();
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatchObject({
      code: "call_active",
      message: "Já há uma chamada aberta.",
      details: { call_id: first.call_id },
    });
  });

  it("429 call_limit month before day, with the next Lisbon month", async () => {
    // Midnight of the 1st in Lisbon: in summer time that is 23:00 UTC of the day before.
    for (const [now, resetsAt] of [
      ["2026-12-11T15:00:00.000Z", "2027-01-01T00:00:00.000Z"],
      ["2027-03-15T12:00:00.000Z", "2027-03-31T23:00:00.000Z"],
      ["2027-07-15T12:00:00.000Z", "2027-07-31T23:00:00.000Z"],
      ["2027-10-15T12:00:00.000Z", "2027-11-01T00:00:00.000Z"],
    ] as const) {
      clock = new Date(now);
      deps = depsAt({ config: { monthEur: 0.01, dayMinutes: 0 + 1 } });
      const r = await mint();
      expect(r.status).toBe(429);
      const error = (await r.json()).error;
      expect(error.details.limit).toBe("month");
      expect(error.message).toBe("Chegaste aos 0.01 € de chamadas deste mês.");
      expect(error.details.resets_at, now).toBe(resetsAt);
    }
  });

  it("429 call_limit day once the day's minutes are used (ended calls count their seconds)", async () => {
    deps = depsAt({ config: { dayMinutes: 10 } });
    const first = await (await mint()).json();
    expect(deps.store.calls.get(first.call_id)!.max_seconds).toBe(600); // min(call, day left)
    await deps.store.updateCall(first.call_id, {
      ended_at: clock.toISOString(),
      end_reason: "hangup",
      seconds: 9.5 * 60,
      cost_eur: 0.1,
    });
    const r = await mint();
    expect(r.status).toBe(429);
    expect((await r.json()).error).toMatchObject({
      details: { limit: "day" },
      message: "Já usaste os 10 minutos de chamadas de hoje.",
    });
  });

  it("a failed mint ends the call at once (error, 0 s, €0) and maps Google's failure", async () => {
    const cases = [
      ["misconfigured", 502, "voice_misconfigured"],
      ["offline", 503, "voice_offline"],
      ["rejected", 502, "voice_rejected"],
    ] as const;
    for (const [failure, status, code] of cases) {
      resetRateLimit();
      deps = depsAt();
      deps.mintResult = { ok: false, failure };
      const r = await mint();
      expect(r.status).toBe(status);
      expect((await r.json()).error.code).toBe(code);
      const [call] = [...deps.store.calls.values()];
      expect(call).toMatchObject({ end_reason: "error", seconds: 0, cost_eur: 0 });
    }
  });

  it("10 tokens a minute, then 429 rate_limited with Retry-After", async () => {
    deps.store.stopped = true; // cheap answers; the limiter runs first
    for (let i = 0; i < 10; i += 1) await mint();
    const r = await mint();
    expect(r.status).toBe(429);
    expect((await r.json()).error.code).toBe("rate_limited");
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("re-mint (call_id given)", () => {
  it("re-mints for the open call: same max_seconds, tokens_minted + 1, expiry from call end", async () => {
    const first = await (await mint()).json();
    const r = await mint({ call_id: first.call_id });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toMatchObject({ call_id: first.call_id, created: false });
    const call = deps.store.calls.get(first.call_id)!;
    expect(call.tokens_minted).toBe(2);
    expect(call.max_seconds).toBe(1800);
    expect(deps.mints[1]!.expiresAt.getTime()).toBe(Date.parse(call.started_at) + 35 * 60_000);
  });

  it("409 call_ended for an ended call; 429 call once past call_ends_at", async () => {
    const first = await (await mint()).json();
    await deps.store.updateCall(first.call_id, {
      ended_at: clock.toISOString(),
      end_reason: "hangup",
      seconds: 5,
    });
    const ended = await mint({ call_id: first.call_id });
    expect(ended.status).toBe(409);
    expect((await ended.json()).error.code).toBe("call_ended");

    resetRateLimit();
    deps = depsAt();
    const second = await (await mint()).json();
    clock = new Date(clock.getTime() + 31 * 60_000);
    const late = await mint({ call_id: second.call_id });
    expect(late.status).toBe(429);
    expect((await late.json()).error).toMatchObject({
      details: { limit: "call", resets_at: null },
      message: "Chegaste aos 30 minutos desta chamada.",
    });
  });
});
