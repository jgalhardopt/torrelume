/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let failing: string | null;
const answer =
  (name: string, data: unknown) =>
  async (...args: unknown[]) => {
    calls.push(`${name} ${JSON.stringify(args)}`);
    return failing === name
      ? { data: { user: null }, error: { code: "x", message: "x" } }
      : { data, error: null };
  };
const profile: { row: unknown; error: { code: string } | null } = { row: null, error: null };
const filters: string[] = [];
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => {
    const query = {
      select: () => query,
      eq: (column: string, value: string) => (filters.push(`${column}=${value}`), query),
      is: (column: string, value: null) => (filters.push(`${column} is ${value}`), query),
      maybeSingle: async () => ({ data: profile.row, error: profile.error }),
    };
    return {
      from: () => query,
      auth: {
        admin: {
          createUser: answer("create", { user: { id: "new" } }),
          updateUserById: answer("update", {}),
          deleteUser: answer("delete", {}),
        },
      },
    };
  },
}));

const { blockAccount, openAccount } = await import("./account");
const { maySignIn } = await import("./sign-in");

beforeEach(() => {
  calls.length = 0;
  filters.length = 0;
  failing = null;
  profile.row = null;
  profile.error = null;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("openAccount", () => {
  it("makes one whose address nobody has to confirm", async () => {
    expect(await openAccount("ana@example.com", null)).toEqual({ ok: true, id: "new" });
    expect(calls).toEqual(['create [{"email":"ana@example.com","email_confirm":true}]']);
  });

  it("replaces an account somebody registered on their own: they may know its password", async () => {
    expect(await openAccount("ana@example.com", { id: "old", role: "viewer" })).toEqual({
      ok: true,
      id: "new",
    });
    expect(calls[0]).toBe('delete ["old"]');
  });

  it("opens the old account of a person who comes back, with a password nobody knows", async () => {
    expect(await openAccount("ana@example.com", { id: "old", role: "member" })).toEqual({
      ok: true,
      id: "old",
    });
    expect(calls[0]).toMatch(/"ban_duration":"none".*"password":"[0-9a-f]{64}"/);
  });

  it("takes the address from whoever left and gives somebody else an account of their own", async () => {
    expect(await openAccount("ana@example.com", { id: "OLD", role: "member" }, "other")).toEqual({
      ok: true,
      id: "new",
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatch(
      /^update \["OLD",\{"email":"old@released\.invalid","email_confirm":true/,
    );
    // The old account stays shut: it is never opened on the way.
    expect(calls[0]).toMatch(/"ban_duration":"876000h".*"password":"[0-9a-f]{64}"/);
    expect(calls[1]).toBe('create [{"email":"ana@example.com","email_confirm":true}]');
  });

  it("makes no second account while the first still holds the address", async () => {
    failing = "update";
    expect(await openAccount("ana@example.com", { id: "old", role: "member" }, "other")).toEqual({
      ok: false,
    });
    expect(calls.some((call) => call.startsWith("create"))).toBe(false);
  });

  it("never touches the owner's, and stops where the auth server refuses", async () => {
    expect(await openAccount("o@example.com", { id: "o", role: "admin" })).toEqual({ ok: false });
    failing = "delete";
    expect(await openAccount("a@example.com", { id: "a", role: "viewer" })).toEqual({ ok: false });
    expect(calls.some((call) => call.startsWith("create"))).toBe(false);
  });
});

it("blocks an account, and says when it could not", async () => {
  expect(await blockAccount("a")).toBe(true);
  failing = "update";
  expect(await blockAccount("a")).toBe(false);
});

describe("maySignIn", () => {
  const ADMIN = "owner@example.com";

  it("is for the owner and for members whose access has not ended", async () => {
    expect(await maySignIn(ADMIN, ADMIN)).toBe(true);
    expect(await maySignIn("ana@example.com", ADMIN)).toBe(false);
    profile.row = { id: "a" };
    expect(await maySignIn("ana@example.com", ADMIN)).toBe(true);
    expect(filters.slice(-3)).toEqual([
      "email=ana@example.com",
      "role=member",
      "closed_at is null",
    ]);
  });

  it("asks the same for every address, and lets only the owner in when it cannot ask", async () => {
    await maySignIn(ADMIN, ADMIN);
    expect(filters).toHaveLength(3);
    profile.error = { code: "42703" };
    expect(await maySignIn(ADMIN, ADMIN)).toBe(true);
    expect(await maySignIn("ana@example.com", ADMIN)).toBe(false);
  });
});
