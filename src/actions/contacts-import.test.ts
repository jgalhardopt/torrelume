import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `src/actions/contacts-import.ts`: the admin gate, Zod over every batch (rows
 * re-normalised, unusable values dropped), the write through `applyImport`, and counts-only logs.
 * The store is a stand-in; `src/lib/crm/import-apply.test.ts` tests the rules against a fake.
 */
const getAdminUser = vi.fn();
const createClient = vi.fn();
const logged = vi.hoisted(() => [] as unknown[][]);
const store = vi.hoisted(() => ({
  readSnapshot: vi.fn(),
  ensureOrganization: vi.fn(),
  insertContacts: vi.fn(),
  insertEmails: vi.fn(),
  updateContact: vi.fn(),
}));

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/crm/import-store", () => ({ supabaseImportStore: () => store }));
vi.mock("@/lib/log", () => ({ log: (...args: unknown[]) => logged.push(args) }));

const { applyContactImport, getImportSnapshot } = await import("./contacts-import");

const EMPTY = { contacts: [], organizations: [] };
const row = (over: Record<string, unknown> = {}) => ({
  key: "r1",
  name: "Tomas Vidal",
  job_title: null,
  organization: "Fennimoor",
  emails: ["Tomas@Fennimoor.example"],
  phones: ["912-345-678"],
  notes: null,
  tags: ["Clientes"],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  logged.length = 0;
  getAdminUser.mockResolvedValue({ id: "admin" });
  createClient.mockResolvedValue({});
  store.readSnapshot.mockResolvedValue(EMPTY);
  store.ensureOrganization.mockResolvedValue("o1");
  store.insertContacts.mockResolvedValue(undefined);
  store.insertEmails.mockResolvedValue(undefined);
});

describe("the admin gate", () => {
  it("refuses both actions without an admin session and reads nothing", async () => {
    getAdminUser.mockResolvedValue(null);
    expect(await getImportSnapshot()).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(await applyContactImport({ rows: [row()] })).toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
    expect(store.readSnapshot).not.toHaveBeenCalled();
  });
});

describe("getImportSnapshot", () => {
  it("answers the snapshot, or a fixed message when the read fails", async () => {
    expect(await getImportSnapshot()).toEqual({ ok: true, snapshot: EMPTY });
    store.readSnapshot.mockRejectedValueOnce(new Error("relation does not exist"));
    expect(await getImportSnapshot()).toEqual({
      ok: false,
      error: { code: "internal_error", message: "Não foi possível ler os contactos." },
    });
  });
});

describe("applyContactImport", () => {
  it("re-normalises the rows, writes them and logs counts only", async () => {
    const result = await applyContactImport({
      rows: [
        row({ emails: ["Tomas@Fennimoor.example", "não é email"], phones: ["912-345-678", "abc"] }),
      ],
      keep_tags: true,
    });
    expect(result).toEqual({
      ok: true,
      created: 1,
      updated: 0,
      skipped: { unchanged: 0, conflict: 0, failed: 0 },
      emailsNotSaved: 0,
    });
    expect(store.insertContacts.mock.calls[0]![0]).toEqual([
      expect.objectContaining({
        name: "Tomas Vidal",
        organization_id: "o1",
        phones: ["912 345 678"],
        tags: ["Clientes"],
      }),
    ]);
    expect(store.insertEmails.mock.calls[0]![0]).toEqual([
      expect.objectContaining({ email: "tomas@fennimoor.example", is_primary: true }),
    ]);
    expect(logged).toEqual([
      [
        "info",
        "crm.import.batch",
        {
          rows: 1,
          created: 1,
          updated: 0,
          unchanged: 0,
          conflict: 0,
          failed: 0,
          emails_not_saved: 0,
        },
      ],
    ]);
    expect(JSON.stringify(logged)).not.toMatch(/Tomas|fennimoor|912/i);
  });

  it("takes the preview's cutoff in PostgREST's format (microseconds, offset)", async () => {
    store.readSnapshot.mockResolvedValue({
      contacts: [
        {
          id: "c1",
          name: "Tomas Antigo",
          job_title: null,
          organization_id: null,
          has_notes: false,
          phones: ["912 345 678"],
          emails: [],
          tags: [],
          created_at: "2026-12-11T08:07:31.123456+00:00",
        },
      ],
      organizations: [],
    });
    const input = { rows: [row({ emails: [], organization: null })], keep_tags: false };
    // Seen by the preview: the phone matches him.
    expect(
      await applyContactImport({ ...input, known_until: "2026-12-11T08:07:31.123456+00:00" }),
    ).toMatchObject({ ok: true, created: 0 });
    // Created after the preview (by an earlier batch): not matched by phone.
    expect(
      await applyContactImport({ ...input, known_until: "2026-12-11T08:07:30.000000+00:00" }),
    ).toMatchObject({ ok: true, created: 1 });
    expect(await applyContactImport({ ...input, known_until: "ontem" })).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
  });

  it("leaves the tags out when Alex does not keep them", async () => {
    await applyContactImport({ rows: [row()], keep_tags: false });
    expect(store.insertContacts.mock.calls[0]![0][0].tags).toEqual([]);
  });

  it.each([
    ["no rows", { rows: [] }],
    ["more than 100 rows", { rows: Array.from({ length: 101 }, (_, i) => row({ key: `r${i}` })) }],
    ["a row without a name", { rows: [row({ name: "  " })] }],
    [
      "six emails",
      { rows: [row({ emails: Array.from({ length: 6 }, (_, i) => `a${i}@x.example`) })] },
    ],
    ["notes over 8000", { rows: [row({ notes: "x".repeat(8001) })] }],
    ["21 tags", { rows: [row({ tags: Array.from({ length: 21 }, (_, i) => `t${i}`) })] }],
  ])("refuses %s (validation) and writes nothing", async (_, input) => {
    const result = await applyContactImport(input as never);
    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(store.readSnapshot).not.toHaveBeenCalled();
  });
});
