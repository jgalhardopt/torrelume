import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const revalidatePath = vi.fn();
vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const { createAgent, setAgentActive, updateAgent } = await import("./agents");

const ID = "11111111-1111-4111-8111-111111111111";
type Row = Record<string, unknown>;

/** One `agents` row to read, and the writes that were sent. */
function mockAgents(row: Row | null, error: { code?: string; message: string } | null = null) {
  const writes: Array<{ op: "insert" | "update"; values: Row }> = [];
  createClient.mockResolvedValue({
    from: () => ({
      insert: async (values: Row) => {
        writes.push({ op: "insert", values });
        return { error };
      },
      update: (values: Row) => {
        writes.push({ op: "update", values });
        return { eq: async () => ({ error }) };
      },
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
    }),
  });
  return writes;
}

const NEW = { name: "Construtor Úm", slug: "", kind: "ai", hermesProfile: "" } as const;

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue({ id: ID });
});

describe("createAgent", () => {
  it("makes the slug from the name and stores no profile when there is none", async () => {
    const writes = mockAgents(null);
    await expect(createAgent(NEW)).resolves.toEqual({ ok: true });
    expect(writes).toEqual([
      {
        op: "insert",
        values: { slug: "construtor-um", name: "Construtor Úm", kind: "ai", hermes_profile: null },
      },
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("never stores a Hermes profile for a person", async () => {
    const writes = mockAgents(null);
    await createAgent({ ...NEW, kind: "human", hermesProfile: "dev" });
    expect(writes[0]?.values).toMatchObject({ kind: "human", hermes_profile: null });
  });

  it.each(["owner", "atlas", "admin", "torrelume"])(
    "refuses the reserved slug %s",
    async (slug) => {
      const writes = mockAgents(null);
      await expect(createAgent({ ...NEW, slug })).resolves.toMatchObject({
        ok: false,
        error: { code: "validation_failed" },
      });
      // The same through the name: "Atlas" would give that slug.
      await expect(createAgent({ ...NEW, name: slug })).resolves.toMatchObject({ ok: false });
      expect(writes).toEqual([]);
    },
  );

  it.each(["Dev", "dev--1", "-dev", "dev ops", "a".repeat(41)])(
    "refuses the slug %j",
    async (slug) => {
      const writes = mockAgents(null);
      await expect(createAgent({ ...NEW, slug })).resolves.toMatchObject({ ok: false });
      expect(writes).toEqual([]);
    },
  );

  it("says which slug is taken", async () => {
    mockAgents(null, { code: "23505", message: "duplicate key" });
    const result = await createAgent({ ...NEW, slug: "dev" });
    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(result.ok ? "" : result.error.message).toContain("dev");
  });

  it("refuses anyone but the admin", async () => {
    getAdminUser.mockResolvedValue(null);
    await expect(createAgent(NEW)).resolves.toMatchObject({ error: { code: "unauthorized" } });
    await expect(setAgentActive(ID, false)).resolves.toMatchObject({ ok: false });
    await expect(updateAgent({ id: ID, name: "x", hermesProfile: "" })).resolves.toMatchObject({
      ok: false,
    });
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("updateAgent", () => {
  it("renames, and clears the profile when the field is empty", async () => {
    const writes = mockAgents({ kind: "ai" });
    await expect(updateAgent({ id: ID, name: " Dev ", hermesProfile: "" })).resolves.toEqual({
      ok: true,
    });
    expect(writes).toEqual([{ op: "update", values: { name: "Dev", hermes_profile: null } }]);
  });
});

describe("setAgentActive", () => {
  it.each(["owner", "atlas"])("keeps %s active", async (slug) => {
    const writes = mockAgents({ slug });
    await expect(setAgentActive(ID, false)).resolves.toMatchObject({ ok: false });
    expect(writes).toEqual([]);
  });

  it("deactivates and activates the others", async () => {
    const writes = mockAgents({ slug: "dev" });
    await setAgentActive(ID, false);
    await setAgentActive(ID, true);
    expect(writes.map(({ values }) => values)).toEqual([{ active: false }, { active: true }]);
  });
});
