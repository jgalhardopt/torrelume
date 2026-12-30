import { beforeEach, describe, expect, it, vi } from "vitest";

const getPerson = vi.fn();
const getAdminUser = vi.fn();
const createClient = vi.fn();
vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));

const { deleteMoneyLine, getProjectMoney, saveMoneyLine, saveProjectMoney, setAtlasMoney } =
  await import("./money");

const PROJECT = "11111111-1111-4111-8111-111111111111";
const LINE = "22222222-2222-4222-8222-222222222222";
const ANA = { id: "ana", email: "ana@example.com", role: "member", name: "Ana" };
const line = {
  kind: "income",
  status: "invoiced",
  label: " First half ",
  amount: 1200.5,
  issued_on: "2026-12-01",
  due_on: null,
  paid_on: null,
  document_url: null,
} as const;

type Answer = { data?: unknown; error?: unknown; count?: number };
/** Every statement answers in turn and writes down what it was asked. */
function mockDb(...answers: Answer[]) {
  const asked: { table: string; call: string; args: unknown[] }[] = [];
  const next = () => Promise.resolve({ data: null, error: null, ...answers.shift() });
  const from = (table: string) => {
    const builder: Record<string, unknown> = {
      maybeSingle: next,
      then: (resolve: (value: unknown) => unknown) => next().then(resolve),
    };
    const METHODS = "select insert update upsert delete eq is order limit contains";
    for (const call of METHODS.split(" ")) {
      builder[call] = (...args: unknown[]) => (asked.push({ table, call, args }), builder);
    }
    return builder;
  };
  const rpc = vi.fn(next);
  createClient.mockResolvedValue({ from, rpc });
  return { asked, rpc };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  getPerson.mockResolvedValue(ANA);
  getAdminUser.mockResolvedValue(null);
});

describe("the money of a project", () => {
  it("asks nothing for somebody without a session", async () => {
    getPerson.mockResolvedValue(null);
    for (const result of [
      await getProjectMoney(PROJECT),
      await saveProjectMoney(PROJECT, { currency: "EUR", agreed_value: 1, note_md: "" }),
      await saveMoneyLine(PROJECT, null, line),
      await deleteMoneyLine(LINE),
      await setAtlasMoney(true),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    }
    expect(createClient).not.toHaveBeenCalled();
  });

  it("reads the value, the lines and how much is filed there", async () => {
    mockDb({ data: null }, { data: [] }, { count: 2 }, { count: 0 });
    expect(await getProjectMoney(PROJECT)).toEqual({
      ok: true,
      summary: null,
      lines: [],
      notes: 2,
      reports: 0,
    });
    mockDb({ error: { code: "57014", message: "slow" } });
    expect((await getProjectMoney(PROJECT)).ok).toBe(false);
  });

  it("writes a line inside its project, and says when the row rules let nothing through", async () => {
    let db = mockDb({ data: [{ id: LINE }] });
    expect(await saveMoneyLine(PROJECT, LINE, line)).toEqual({ ok: true });
    expect(db.asked.filter((entry) => entry.call === "eq").map((entry) => entry.args)).toEqual([
      ["id", LINE],
      ["project_id", PROJECT],
    ]);
    expect(db.asked.find((entry) => entry.call === "update")?.args[0]).toMatchObject({
      label: "First half",
    });
    for (const act of [
      () => saveMoneyLine(PROJECT, LINE, line),
      () => deleteMoneyLine(LINE),
      () => saveProjectMoney(PROJECT, { currency: "EUR", agreed_value: null, note_md: "" }),
    ]) {
      db = mockDb({ data: [] });
      expect(await act()).toMatchObject({ ok: false, error: { code: "not_found" } });
      expect(db.asked.length).toBeGreaterThan(0);
    }
  });

  it.each([
    ["no name", { label: "  " }],
    ["nothing", { amount: 0 }],
    ["less than a cent", { amount: 0.001 }],
    ["more than the column holds", { amount: 1e13 }],
    ["paid before it is paid", { paid_on: "2026-12-02" }],
    ["a link that is not https", { document_url: "javascript:alert(1)" }],
    ["a day that does not exist", { due_on: "2026-02-31" }],
  ])("refuses a line with %s", async (_name, change) => {
    mockDb();
    expect(await saveMoneyLine(PROJECT, null, { ...line, ...change })).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("the switch for Atlas", () => {
  it("is the owner's", async () => {
    expect(await setAtlasMoney(true)).toMatchObject({ error: { code: "unauthorized" } });
  });

  it("says when Atlas has no key to give it to, and not when it was on already", async () => {
    getAdminUser.mockResolvedValue({ id: "o", email: "o@example.com" });
    let db = mockDb({ data: 1 });
    expect(await setAtlasMoney(true)).toEqual({ ok: true, on: true });
    expect(db.rpc).toHaveBeenCalledWith("atlas_money_access", { p_allowed: true });
    db = mockDb({ data: 0 }, { count: 1 });
    expect(await setAtlasMoney(true)).toEqual({ ok: true, on: true });
    db = mockDb({ data: 0 }, { count: 0 });
    expect((await setAtlasMoney(true)).ok).toBe(false);
    db = mockDb({ data: 0 });
    expect(await setAtlasMoney(false)).toEqual({ ok: true, on: false });
  });
});
