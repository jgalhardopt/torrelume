/**
 * The owner moves the phase from the project card (admin first, Zod, the cookie client), and
 * reads the history; the database stamps him as the actor (pgTAP 095 §7).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson: getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const { listPhaseHistory, setProjectPhase } = await import("./project-phase");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const PROJECT = "11111111-0000-4000-8000-000000000001";

type Result = { data: unknown; error: { message: string } | null };
function chain(result: Result) {
  const calls: { method: string; args: unknown[] }[] = [];
  const q: Record<string, unknown> = { calls };
  for (const m of ["select", "update", "eq", "order", "limit"]) {
    q[m] = (...args: unknown[]) => {
      calls.push({ method: m, args });
      return q;
    };
  }
  q.maybeSingle = async () => result;
  q.then = (resolve: (v: Result) => unknown) => Promise.resolve(result).then(resolve);
  return q as typeof q & { calls: typeof calls };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

describe("setProjectPhase", () => {
  it("refuses without an admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    expect(await setProjectPhase({ projectId: PROJECT, phase: "build", note: "" })).toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("refuses an unknown phase and a note over 500 characters", async () => {
    expect(await setProjectPhase({ projectId: PROJECT, phase: "done", note: "" })).toMatchObject({
      ok: false,
    });
    expect(
      await setProjectPhase({ projectId: PROJECT, phase: "build", note: "x".repeat(501) }),
    ).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("writes phase + note on the admin session and returns what the database stamped", async () => {
    const state = {
      phase: "review",
      phase_note: "a rever",
      phase_updated_at: "2026-11-10T19:00:00+00:00",
      phase_updated_by: "owner",
    };
    const q = chain({ data: state, error: null });
    createClient.mockResolvedValue({ from: vi.fn(() => q) });

    const result = await setProjectPhase({
      projectId: PROJECT,
      phase: "review",
      note: "  a rever  ",
    });
    expect(result).toEqual({ ok: true, state });
    // Only phase and note are sent: who and when are the trigger's (a client value is overwritten).
    expect(q.calls.find((c) => c.method === "update")?.args[0]).toEqual({
      phase: "review",
      phase_note: "a rever",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("an empty note clears it; a missing project is not_found", async () => {
    const q = chain({ data: null, error: null });
    createClient.mockResolvedValue({ from: vi.fn(() => q) });
    expect(
      await setProjectPhase({ projectId: PROJECT, phase: "paused", note: "   " }),
    ).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(q.calls.find((c) => c.method === "update")?.args[0]).toEqual({
      phase: "paused",
      phase_note: null,
    });
  });
});

describe("listPhaseHistory", () => {
  it("returns the newest rows and drops any that do not parse (a non-https evidence link)", async () => {
    const good = {
      id: 2,
      project_id: PROJECT,
      from_phase: "build",
      to_phase: "review",
      note: null,
      evidence_url: "https://github.com/x/y/pull/1",
      actor: "agent:builder-1",
      mandate_id: null,
      changed_at: "2026-11-10T19:00:00+00:00",
    };
    const bad = { ...good, id: 3, evidence_url: "javascript:alert(1)" };
    const q = chain({ data: [bad, good], error: null });
    createClient.mockResolvedValue({ from: vi.fn(() => q) });
    expect(await listPhaseHistory(PROJECT)).toEqual({ ok: true, history: [good] });
    expect(q.calls.find((c) => c.method === "eq")?.args).toEqual(["project_id", PROJECT]);
  });

  it("refuses without an admin and for a bad id", async () => {
    expect(await listPhaseHistory("x")).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    getAdminUser.mockResolvedValue(null);
    expect(await listPhaseHistory(PROJECT)).toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
  });
});
