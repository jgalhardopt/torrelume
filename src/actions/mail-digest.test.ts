/**
 * ADR-0026 D3 — Definições → Correio → Resumo agendado: admin only, validated, only
 * accounts the owner opened to Atlas, stored in app_settings without any scope.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const revalidatePath = vi.fn();
const setAppSetting = vi.fn();
const allowedRows = vi.fn();
const inFilter = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/settings/store", () => ({ setAppSetting }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => ({
      select: () => ({
        in: async (column: string, values: string[]) => {
          inFilter(table, column, values);
          return allowedRows();
        },
      }),
    }),
  }),
}));

const { saveMailDigestSettings } = await import("./mail-digest");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const ACC1 = "11111111-1111-4111-8111-111111111111";
const ACC2 = "22222222-2222-4222-8222-222222222222";
const INPUT = {
  enabled: true,
  account_ids: [ACC1],
  folders: ["INBOX"],
  times: ["18:00", "08:15"],
  weekdays: [5, 1, 2, 3, 4],
};

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
  setAppSetting.mockResolvedValue(undefined);
  allowedRows.mockReturnValue({ data: [{ account_id: ACC1 }], error: null });
});

describe("saveMailDigestSettings", () => {
  it("stores the normalised setting under mail_digest and revalidates /settings", async () => {
    expect(await saveMailDigestSettings(INPUT)).toEqual({ ok: true });
    expect(inFilter).toHaveBeenCalledWith("mail_agent_accounts", "account_id", [ACC1]);
    expect(setAppSetting).toHaveBeenCalledWith(
      "mail_digest",
      {
        enabled: true,
        account_ids: [ACC1],
        folders: ["INBOX"],
        times: ["08:15", "18:00"],
        weekdays: [1, 2, 3, 4, 5],
      },
      ADMIN.id,
    );
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
  });

  it("never stores a scope: extra keys from the client are dropped", async () => {
    await saveMailDigestSettings({ ...INPUT, scope: "content", include_body: true } as never);
    const stored = setAppSetting.mock.calls[0]![1] as Record<string, unknown>;
    expect(Object.keys(stored).sort()).toEqual([
      "account_ids",
      "enabled",
      "folders",
      "times",
      "weekdays",
    ]);
  });

  it("refuses without an admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    const result = await saveMailDigestSettings(INPUT);
    expect(result).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(setAppSetting).not.toHaveBeenCalled();
  });

  it("refuses bad times, no days, or switched on with no account, in Portuguese", async () => {
    const cases: [Partial<typeof INPUT>, string][] = [
      [{ times: ["8h15"] }, "Horas inválidas"],
      [{ times: [] }, "Horas inválidas"],
      [{ weekdays: [] }, "pelo menos um dia"],
      [{ account_ids: [] }, "pelo menos uma conta"],
      [{ folders: [""] }, "Pastas inválidas"],
    ];
    for (const [over, text] of cases) {
      const result = await saveMailDigestSettings({ ...INPUT, ...over });
      expect(result.ok, JSON.stringify(over)).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("validation_failed");
        expect(result.error.message).toContain(text);
      }
    }
    expect(setAppSetting).not.toHaveBeenCalled();
  });

  it("refuses an account Alex has not opened to Atlas", async () => {
    const result = await saveMailDigestSettings({ ...INPUT, account_ids: [ACC1, ACC2] });
    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(setAppSetting).not.toHaveBeenCalled();
  });

  it("switched off with no account is fine (nothing to check)", async () => {
    expect(await saveMailDigestSettings({ ...INPUT, enabled: false, account_ids: [] })).toEqual({
      ok: true,
    });
    expect(inFilter).not.toHaveBeenCalled();
  });

  it("a database error is a fixed message, never the database's text", async () => {
    allowedRows.mockReturnValue({ data: null, error: { message: "relation does not exist" } });
    const checkFailed = await saveMailDigestSettings(INPUT);
    expect(checkFailed).toMatchObject({ ok: false, error: { code: "internal_error" } });
    if (!checkFailed.ok) expect(checkFailed.error.message).not.toContain("relation");

    allowedRows.mockReturnValue({ data: [{ account_id: ACC1 }], error: null });
    setAppSetting.mockRejectedValue(new Error("torrelume settings: failed to write — boom"));
    const writeFailed = await saveMailDigestSettings(INPUT);
    expect(writeFailed).toMatchObject({ ok: false, error: { code: "internal_error" } });
    if (!writeFailed.ok) expect(writeFailed.error.message).not.toContain("boom");
  });
});
