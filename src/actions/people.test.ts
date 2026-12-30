import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const openAccount = vi.fn();
const blockAccount = vi.fn();
vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/people/account", () => ({ openAccount, blockAccount }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const people = await import("./people");

const OWNER = { id: "00000000-0000-4000-8000-000000000001", email: "owner@example.com" };
const ANA = "11111111-1111-4111-8111-111111111111";
const TEAM = "22222222-2222-4222-8222-222222222222";
const GRANT = {
  personId: ANA,
  teamId: null,
  projectId: null,
  lead: false,
  work: "write",
  docs: "write",
  clients: "none",
  money: "none",
} as const;

const rpc = vi.fn();
const upsert = vi.fn();
let known: Record<string, unknown> | null;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("LOGIN_CODE_LENGTH", "8");
  known = null;
  getAdminUser.mockResolvedValue(OWNER);
  openAccount.mockResolvedValue({ ok: true, id: ANA });
  blockAccount.mockResolvedValue(true);
  rpc.mockResolvedValue({ data: 2, error: null });
  upsert.mockResolvedValue({ error: null });
  const read = { eq: () => read, maybeSingle: async () => ({ data: known, error: null }) };
  createClient.mockResolvedValue({ rpc, from: () => ({ select: () => read, upsert }) });
});

describe("the owner only", () => {
  it("does nothing for anybody else, whatever they send", async () => {
    getAdminUser.mockResolvedValue(null);
    for (const result of [
      await people.invitePerson({ name: "Ana", email: "ana@example.com" }),
      await people.removePerson(ANA, null),
      await people.saveGrant(GRANT),
      await people.deleteGrant(ANA),
      await people.saveTeam(null, "Development"),
      await people.deleteTeam(TEAM),
      await people.setTeamMember(TEAM, ANA, true),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    }
    expect(createClient).not.toHaveBeenCalled();
    expect(openAccount).not.toHaveBeenCalled();
    expect(blockAccount).not.toHaveBeenCalled();
  });
});

describe("invitePerson", () => {
  it("makes the account, then lets the person in, in the owner's session", async () => {
    const result = await people.invitePerson({ name: " Ana ", email: "Ana@Example.com" });
    expect(result).toEqual({ ok: true, id: ANA });
    expect(openAccount).toHaveBeenCalledWith("ana@example.com", null, "same");
    expect(rpc).toHaveBeenCalledWith("person_admit", { p_profile_id: ANA, p_name: "Ana" });
  });

  it("refuses the owner's address, a bad one, and somebody who is already in", async () => {
    expect((await people.invitePerson({ name: "x", email: OWNER.email })).ok).toBe(false);
    expect((await people.invitePerson({ name: "x", email: "ana" })).ok).toBe(false);
    known = { id: ANA, role: "member", closed_at: null };
    expect((await people.invitePerson({ name: "x", email: "ana@example.com" })).ok).toBe(false);
    expect(openAccount).not.toHaveBeenCalled();
  });

  it("asks for long codes first: every address is one more to guess at", async () => {
    vi.stubEnv("LOGIN_CODE_LENGTH", "6");
    const result = await people.invitePerson({ name: "Ana", email: "ana@example.com" });
    expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining("8") } });
    expect(openAccount).not.toHaveBeenCalled();
  });

  it("asks before an address is let in again, and never opens the old account on its own", async () => {
    known = { id: ANA, role: "member", name: "Ana", closed_at: "2026-12-20T10:00:00Z" };
    const asked = await people.invitePerson({ name: "Ana", email: "ana@example.com" });
    expect(asked).toMatchObject({
      ok: false,
      former: { id: ANA, name: "Ana", until: "2026-12-20T10:00:00Z" },
    });
    // An answer given about another account is no answer.
    const other = await people.invitePerson({
      name: "Ana",
      email: "ana@example.com",
      former: { id: TEAM, same: true },
    });
    expect(other).toMatchObject({ ok: false, former: { id: ANA } });
    expect(openAccount).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("gives the same person the old account, and somebody else one of their own", async () => {
    known = { id: ANA, role: "member", name: "Ana", closed_at: "2026-12-20T10:00:00Z" };
    const input = { name: "Ana", email: "ana@example.com" };
    expect((await people.invitePerson({ ...input, former: { id: ANA, same: true } })).ok).toBe(
      true,
    );
    expect(openAccount).toHaveBeenLastCalledWith("ana@example.com", known, "same");
    openAccount.mockResolvedValue({ ok: true, id: TEAM });
    expect(await people.invitePerson({ ...input, former: { id: ANA, same: false } })).toEqual({
      ok: true,
      id: TEAM,
    });
    expect(openAccount).toHaveBeenLastCalledWith("ana@example.com", known, "other");
    expect(rpc).toHaveBeenLastCalledWith("person_admit", { p_profile_id: TEAM, p_name: "Ana" });
  });

  it("takes no answer where nothing was asked, and no address that was given up", async () => {
    await people.invitePerson({
      name: "Ana",
      email: "ana@example.com",
      former: { id: ANA, same: false },
    });
    expect(openAccount).toHaveBeenLastCalledWith("ana@example.com", null, "same");
    openAccount.mockClear();
    const released = await people.invitePerson({ name: "x", email: `${ANA}@released.invalid` });
    const bad = await people.invitePerson({
      name: "x",
      email: "ana@example.com",
      former: { id: "ana", same: true },
    });
    expect([released.ok, bad.ok]).toEqual([false, false]);
    expect(openAccount).not.toHaveBeenCalled();
  });

  it("admits nobody without an account", async () => {
    openAccount.mockResolvedValue({ ok: false });
    expect((await people.invitePerson({ name: "Ana", email: "ana@example.com" })).ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("removePerson", () => {
  it("closes the access before it blocks the account, and says how many tasks were left", async () => {
    expect(await people.removePerson(ANA, TEAM)).toEqual({ ok: true, tasks: 2 });
    expect(rpc).toHaveBeenCalledWith("person_close", { p_profile_id: ANA, p_tasks_to: TEAM });
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(blockAccount.mock.invocationCallOrder[0]!);
  });

  it("has done its work even when the auth server is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    blockAccount.mockResolvedValue(false);
    expect((await people.removePerson(ANA, null)).ok).toBe(true);
  });
});

describe("saveGrant", () => {
  it("names the role the levels are, and nothing the caller says", async () => {
    expect((await people.saveGrant({ ...GRANT, preset: "lead" } as typeof GRANT)).ok).toBe(true);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ profile_id: ANA, team_id: null, project_id: null, preset: "team" }),
      { onConflict: "profile_id,team_id,project_id" },
    );
  });

  it("is for a person or a department, never both or neither", async () => {
    expect((await people.saveGrant({ ...GRANT, teamId: TEAM })).ok).toBe(false);
    expect((await people.saveGrant({ ...GRANT, personId: null })).ok).toBe(false);
    expect(upsert).not.toHaveBeenCalled();
  });
});
