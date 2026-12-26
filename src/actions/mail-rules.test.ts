import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/mail/accounts", () => ({ loadAllMailCredentials: vi.fn() }));
vi.mock("@/lib/mail/rules", () => ({ runMailRules: vi.fn(), applyRuleToRecent: vi.fn() }));

const { reorderMailRules, saveMailRule, setMailRuleEnabled } = await import("./mail-rules");
const ACC = "11111111-1111-4111-8111-111111111111";

function mockInsert() {
  const inserted: unknown[] = [];
  const builder: Record<string, unknown> = {};
  for (const k of ["select", "order", "limit", "eq"]) builder[k] = () => builder;
  builder.insert = (v: unknown) => (inserted.push(v), builder);
  builder.maybeSingle = () => Promise.resolve({ data: { id: "r1" }, error: null });
  builder.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: [{ sort_order: 4 }], error: null }).then(resolve);
  createClient.mockResolvedValue({ from: () => builder });
  return inserted;
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue({ id: "a" });
});

describe("saveMailRule (ADR-0028 D6)", () => {
  it("needs a condition, an action, and an account for a move", async () => {
    mockInsert();
    expect(await saveMailRule(null, { name: "x", mark_read: true })).toMatchObject({
      ok: false,
      error: { message: "Indique pelo menos uma condição." },
    });
    expect(await saveMailRule(null, { name: "x", subject_contains: "a" })).toMatchObject({
      ok: false,
      error: { message: "Indique pelo menos uma ação." },
    });
    expect(
      await saveMailRule(null, { name: "x", subject_contains: "a", move_to: "Arquivo" }),
    ).toMatchObject({ ok: false, error: { message: expect.stringContaining("uma conta") } });
  });

  it("blank conditions are null; a new rule goes last", async () => {
    const inserted = mockInsert();
    expect(
      await saveMailRule(null, {
        name: " Faturas ",
        from_contains: "faturas@",
        subject_contains: "  ",
        mark_read: true,
        account_id: ACC,
      }),
    ).toEqual({ ok: true, id: "r1" });
    expect(inserted[0]).toMatchObject({
      name: "Faturas",
      from_contains: "faturas@",
      subject_contains: null,
      sort_order: 5,
      account_id: ACC,
    });
  });

  it("'ligar ao projeto' alone is an action", async () => {
    const inserted = mockInsert();
    const project = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    expect(
      await saveMailRule(null, {
        name: "Fennimoor",
        from_contains: "@fennimoor.example",
        link_project_id: project,
      }),
    ).toEqual({ ok: true, id: "r1" });
    expect(inserted[0]).toMatchObject({ link_project_id: project, tag_id: null, move_to: null });
    expect(
      await saveMailRule(null, { name: "x", from_contains: "a", link_project_id: "nope" }),
    ).toMatchObject({ ok: false });
  });
});

describe("setMailRuleEnabled (ADR-0028 A6)", () => {
  function mockRule(rule: Record<string, unknown> | null) {
    const updates: unknown[] = [];
    const builder: Record<string, unknown> = {};
    for (const k of ["select", "eq"]) builder[k] = () => builder;
    builder.update = (v: unknown) => (updates.push(v), builder);
    builder.maybeSingle = () => Promise.resolve({ data: rule, error: null });
    builder.then = (resolve: (v: unknown) => unknown) =>
      Promise.resolve({ data: null, error: null }).then(resolve);
    createClient.mockResolvedValue({ from: () => builder });
    return updates;
  }
  const RULE = "22222222-2222-4222-8222-222222222222";
  const none = { tag_id: null, mark_read: false, move_to: null, link_project_id: null };

  it("will not switch on a rule left without an action", async () => {
    const updates = mockRule(none);
    expect(await setMailRuleEnabled(RULE, true)).toMatchObject({
      ok: false,
      error: { code: "validation_failed", message: expect.stringContaining("não tem ação") },
    });
    expect(updates).toHaveLength(0);
  });

  it("switches on a rule with an action, and off any rule", async () => {
    let updates = mockRule({ ...none, mark_read: true });
    expect(await setMailRuleEnabled(RULE, true)).toEqual({ ok: true });
    expect(updates).toEqual([{ enabled: true }]);
    updates = mockRule(none);
    expect(await setMailRuleEnabled(RULE, false)).toEqual({ ok: true });
    expect(updates).toEqual([{ enabled: false }]);
  });
});

describe("reorderMailRules", () => {
  const OTHER = "22222222-2222-4222-8222-222222222222";
  it("sends the whole order in one call", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    createClient.mockResolvedValue({ rpc });
    expect(await reorderMailRules([OTHER, ACC])).toEqual({ ok: true });
    expect(rpc.mock.calls).toEqual([["mail_rules_reorder", { p_ids: [OTHER, ACC] }]]);
  });

  it("says when it failed, and asks nothing without the admin", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { code: "XX000", message: "x" } }));
    createClient.mockResolvedValue({ rpc });
    expect(await reorderMailRules([ACC])).toMatchObject({ ok: false });
    getAdminUser.mockResolvedValue(null);
    expect(await reorderMailRules([ACC])).toMatchObject({ error: { code: "unauthorized" } });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
