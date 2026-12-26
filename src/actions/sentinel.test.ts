/**
 * The kill-switch server action: admin first, then the RPC as the owner's own session, then
 * one immediate gateway pass that may fail without failing the action. It reports
 * the global keys it suspended, and "Reativar chaves globais" (resumeGlobalKeys) brings them back.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const revalidatePath = vi.fn();
const runReconcile = vi.fn();
const createReconcileDeps = vi.fn(() => ({ marker: "deps" }));

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/sentinel/deps", () => ({ createReconcileDeps }));
vi.mock("@/lib/sentinel/reconcile", () => ({ runReconcile }));
const stopKilledCallHandoffs = vi.fn(async () => 0);
vi.mock("@/lib/voice/kill", () => ({ stopKilledCallHandoffs }));

const { killSwitch, resumeGlobalKeys } = await import("./sentinel");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const M1 = "11111111-1111-4111-8111-111111111111";
const M2 = "11111111-1111-4111-8111-111111111112";
const K1 = "22222222-2222-4222-8222-222222222221";
const K2 = "22222222-2222-4222-8222-222222222222";

function mockRpc(result: { data: unknown; error: { message: string; code?: string } | null }) {
  const rpc = vi.fn(async () => result);
  createClient.mockResolvedValue({ rpc });
  return rpc;
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
  runReconcile.mockResolvedValue({
    gateway: "ok",
    keys: 2,
    disabled: 2,
    deleted: 0,
    failed: 0,
    drift: 0,
  });
});

describe("killSwitch", () => {
  it("refuses without an admin session and calls nothing", async () => {
    getAdminUser.mockResolvedValue(null);
    const rpc = mockRpc({ data: null, error: null });
    expect(await killSwitch({ reason: "x" })).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(runReconcile).not.toHaveBeenCalled();
  });

  it("refuses a reason over 300 characters", async () => {
    const rpc = mockRpc({ data: null, error: null });
    const result = await killSwitch({ reason: "x".repeat(301) });
    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("runs kill_switch as the admin session, then disables the gateway keys at once", async () => {
    const rpc = mockRpc({
      data: {
        paused: 2,
        mandate_ids: [M1, M2],
        event_id: 41,
        suspended_keys: 2,
        key_ids: [K1, K2],
      },
      error: null,
    });
    const result = await killSwitch({ reason: "  prompt injection suspeita  " });

    expect(rpc).toHaveBeenCalledWith("kill_switch", { p_reason: "prompt injection suspeita" });
    expect(createReconcileDeps).toHaveBeenCalledTimes(1);
    expect(runReconcile).toHaveBeenCalledWith({ marker: "deps" });
    expect(result).toEqual({
      ok: true,
      paused: 2,
      mandateIds: [M1, M2],
      eventId: 41,
      suspendedKeys: 2,
      gateway: { state: "ok", disabled: 2, deleted: 0 },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("a database still on 051 (no suspended_keys) reads as 0 keys suspended, not a failure", async () => {
    mockRpc({ data: { paused: 1, mandate_ids: [M1], event_id: 44 }, error: null });
    expect(await killSwitch({ reason: "x" })).toMatchObject({ ok: true, suspendedKeys: 0 });
  });

  it("names the page as the reason when none is given", async () => {
    const rpc = mockRpc({ data: { paused: 0, mandate_ids: [], event_id: 42 }, error: null });
    await killSwitch();
    expect(rpc).toHaveBeenCalledWith("kill_switch", { p_reason: "Parar tudo (página Sentinela)" });
  });

  it("a gateway that cannot be reached does not fail the kill switch", async () => {
    mockRpc({ data: { paused: 1, mandate_ids: [M1], event_id: 43 }, error: null });
    runReconcile.mockRejectedValue(new Error("boom"));
    const result = await killSwitch({ reason: "x" });
    expect(result).toMatchObject({ ok: true, paused: 1, gateway: null });
  });

  it("reports a database refusal (e.g. not admin by is_admin()) without running the gateway pass", async () => {
    mockRpc({
      data: null,
      error: { message: "kill_switch: an admin session is required", code: "42501" },
    });
    const result = await killSwitch({ reason: "x" });
    expect(result).toEqual({
      ok: false,
      error: { code: "internal_error", message: "O kill switch falhou na base de dados." },
    });
    expect(runReconcile).not.toHaveBeenCalled();
    expect(stopKilledCallHandoffs).not.toHaveBeenCalled();
  });

  it("ADR-0029 A1 (2): stops the call hand-offs upstream after kill_switch; a failure fails nothing", async () => {
    mockRpc({ data: { paused: 1, mandate_ids: [M1], event_id: 43 }, error: null });
    stopKilledCallHandoffs.mockRejectedValueOnce(new Error("hermes down"));
    const result = await killSwitch({ reason: "x" });
    expect(stopKilledCallHandoffs).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: true, paused: 1 });
  });
});

describe("resumeGlobalKeys", () => {
  it("refuses without an admin session and calls nothing", async () => {
    getAdminUser.mockResolvedValue(null);
    const rpc = mockRpc({ data: null, error: null });
    expect(await resumeGlobalKeys()).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a note over 500 characters before calling the database", async () => {
    const rpc = mockRpc({ data: null, error: null });
    expect(await resumeGlobalKeys({ note: "x".repeat(501) })).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("calls global_keys_resume on the admin's cookie session and reports the count", async () => {
    const rpc = mockRpc({ data: { ok: true, resumed: 3, key_ids: [K1, K2, M1] }, error: null });
    expect(await resumeGlobalKeys()).toEqual({ ok: true, resumed: 3 });
    expect(createClient).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("global_keys_resume", {
      p_note: "Reativar chaves globais (página Sentinela)",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/sentinela");
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
    // Resuming keys is not a kill switch: no gateway pass.
    expect(runReconcile).not.toHaveBeenCalled();
  });

  it("passes Alex's note", async () => {
    const rpc = mockRpc({ data: { ok: true, resumed: 0, key_ids: [] }, error: null });
    expect(await resumeGlobalKeys({ note: "  falso alarme  " })).toEqual({ ok: true, resumed: 0 });
    expect(rpc).toHaveBeenCalledWith("global_keys_resume", { p_note: "falso alarme" });
  });

  it("a database error or refusal is a sentence, never the database text", async () => {
    mockRpc({ data: null, error: { message: "global_keys_resume: an admin session is required" } });
    expect(await resumeGlobalKeys()).toEqual({
      ok: false,
      error: { code: "internal_error", message: "Não foi possível reativar as chaves globais." },
    });
    mockRpc({ data: { ok: false, reason: "invalid_note" }, error: null });
    expect(await resumeGlobalKeys()).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    mockRpc({ data: { unexpected: true }, error: null });
    expect(await resumeGlobalKeys()).toMatchObject({
      ok: false,
      error: { code: "internal_error" },
    });
  });
});
