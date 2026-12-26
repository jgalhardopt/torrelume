/**
 * @vitest-environment node
 *
 * Accounts through the service-role client (mocked): no password leaves as a MailAccount.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const row = {
  id: "acc-1",
  label: "Studio",
  email: "alex@example.test",
  imap_host: "imap.example.com",
  imap_port: 993,
  imap_tls: true,
  smtp_host: "smtp.example.com",
  smtp_port: 465,
  smtp_tls: true,
  username: "alex@example.test",
  append_sent: true,
  sort_order: 0,
  password_secret_id: "secret-uuid" as string | null,
};

let rows = [row];
const rpc = vi.fn(async (fn: string, _args: unknown) => ({
  data: fn === "mail_account_password" ? "pw-from-vault" : null,
  error: null,
}));
const query = {
  select: vi.fn(() => query),
  order: vi.fn(() => query),
  eq: vi.fn((_c: string, id: string) => {
    rows = rows.filter((r) => r.id === id);
    return query;
  }),
  maybeSingle: vi.fn(async () => ({ data: rows[0] ?? null, error: null })),
  then: (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null }),
};
const createServiceClient = vi.fn(() => ({ from: vi.fn(() => query), rpc }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient }));

const { listMailAccounts, loadAllMailCredentials, loadMailCredentials, setMailAccountPassword } =
  await import("./accounts");

beforeEach(() => {
  rows = [row];
  vi.clearAllMocks();
});

describe("accounts", () => {
  it("lists accounts without any password, with hasPassword", async () => {
    const list = await listMailAccounts();
    expect(list).toEqual([
      expect.objectContaining({ id: "acc-1", imapHost: "imap.example.com", hasPassword: true }),
    ]);
    expect(JSON.stringify(list)).not.toContain("pw-from-vault");
    expect(JSON.stringify(list)).not.toContain("secret-uuid");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("loads credentials through mail_account_password", async () => {
    const c = await loadMailCredentials("acc-1");
    expect(rpc).toHaveBeenCalledWith("mail_account_password", { p_account_id: "acc-1" });
    expect(c.password).toBe("pw-from-vault");
  });

  it("not_found and no_password", async () => {
    await expect(loadMailCredentials("nope")).rejects.toMatchObject({ code: "not_found" });
    rows = [{ ...row, password_secret_id: null }];
    await expect(loadMailCredentials("acc-1")).rejects.toMatchObject({ code: "no_password" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("splits accounts with and without a password", async () => {
    rows = [row, { ...row, id: "acc-2", password_secret_id: null }];
    const r = await loadAllMailCredentials();
    expect(r.credentials.map((c) => c.id)).toEqual(["acc-1"]);
    expect(r.missing.map((m) => m.id)).toEqual(["acc-2"]);
  });

  it("sets a password through mail_account_set_password and refuses an empty one", async () => {
    await setMailAccountPassword("acc-1", "novo");
    expect(rpc).toHaveBeenCalledWith("mail_account_set_password", {
      p_account_id: "acc-1",
      p_password: "novo",
    });
    await expect(setMailAccountPassword("acc-1", "")).rejects.toMatchObject({ code: "invalid" });
  });
});
