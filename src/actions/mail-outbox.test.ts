import { beforeEach, describe, expect, it, vi } from "vitest";

import { fakeDb, type Row } from "@/lib/mail/__fixtures__/outbox-db";
import { MailError } from "@/lib/mail/errors";

const getAdminUser = vi.fn();
const createServiceClient = vi.fn();
const loadMailCredentials = vi.fn();
const saveDraft = vi.fn();
const sendRaw = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient }));
vi.mock("@/lib/mail/accounts", () => ({ loadMailCredentials }));
vi.mock("@/lib/mail/imap", () => ({ saveDraft }));
vi.mock("@/lib/mail/smtp", () => ({ sendRaw, buildRawMessage: vi.fn() }));

const { cancelScheduled, editScheduled, sendScheduledNow } = await import("./mail-outbox");

const ACC = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const PATH = `${ACC}/${ID}.eml`;
const RAW = Buffer.from("Date: Fri, 11 Dec 2026 09:00:00 +0000\r\nSubject: x\r\n\r\nolá\r\n");

function setup(status: string) {
  const rows: Row[] = [
    {
      id: ID,
      account_id: ACC,
      status,
      send_at: "2026-12-11T09:00:00.000Z",
      to_addrs: ["clara@example.com"],
      cc_addrs: [],
      bcc_addrs: ["oculto@example.com"],
      envelope_to: ["clara@example.com", "oculto@example.com"],
      subject: "x",
      message_id: "<m@x>",
      storage_path: PATH,
    },
  ];
  const fake = fakeDb(rows);
  fake.files.set(PATH, RAW);
  createServiceClient.mockReturnValue(fake.db);
  return { rows, fake };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue({ id: "a" });
  loadMailCredentials.mockResolvedValue({ id: ACC, email: "alex@example.com", appendSent: true });
});

describe("admin gate", () => {
  it("does nothing without an admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    expect(await cancelScheduled(ID)).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(await editScheduled(ID)).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(await sendScheduledNow(ID)).toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});

describe("cancelScheduled", () => {
  it("cancels a waiting message and deletes its copy; a second cancel finds nothing", async () => {
    const { rows, fake } = setup("queued");
    expect(await cancelScheduled(ID)).toEqual({ ok: true });
    expect(rows[0]).toMatchObject({ status: "cancelled", storage_path: null });
    expect(fake.files.size).toBe(0);
    expect(await cancelScheduled(ID)).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("cannot cancel a message being sent", async () => {
    const { rows } = setup("sending");
    expect(await cancelScheduled(ID)).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(rows[0]!.status).toBe("sending");
  });
});

describe("editScheduled", () => {
  it("files it in Drafts as a torrelume draft with its Bcc, then drops the copy", async () => {
    const { rows, fake } = setup("queued");
    saveDraft.mockResolvedValue({ mailbox: "Drafts", uid: 7, replacedOld: false });
    expect(await editScheduled(ID)).toEqual({
      ok: true,
      ref: { accountId: ACC, mailbox: "Drafts", uid: 7 },
    });
    const raw = String(saveDraft.mock.calls[0]![1]);
    expect(raw.startsWith("X-Torrelume-Draft: 1\r\nBcc: oculto@example.com\r\n")).toBe(true);
    expect(rows[0]).toMatchObject({ status: "cancelled", storage_path: null });
    expect(fake.files.size).toBe(0);
  });

  it("puts a held message back as it was when Drafts refuses it", async () => {
    const { rows, fake } = setup("failed");
    saveDraft.mockRejectedValue(
      new MailError("no_folder", "Esta conta não tem pasta de rascunhos."),
    );
    expect(await editScheduled(ID)).toMatchObject({
      ok: false,
      error: { message: "Esta conta não tem pasta de rascunhos." },
    });
    expect(rows[0]).toMatchObject({ status: "failed", storage_path: PATH });
    expect(fake.files.size).toBe(1);
  });
});

describe("sendScheduledNow", () => {
  it("sends a held message at once and drops the copy", async () => {
    const { rows, fake } = setup("failed");
    sendRaw.mockResolvedValue({
      messageId: "<m@x>",
      accepted: ["clara@example.com"],
      rejected: [],
      appended: true,
      appendError: null,
    });
    expect(await sendScheduledNow(ID)).toEqual({ ok: true, note: "Mensagem enviada." });
    expect(sendRaw.mock.calls[0]![1]).toMatchObject({
      envelope: { from: "alex@example.com", to: ["clara@example.com", "oculto@example.com"] },
    });
    expect(rows[0]).toMatchObject({ status: "sent", storage_path: null });
    expect(fake.files.size).toBe(0);
  });

  it("refuses one already being sent, and reports a refusal without Telegram", async () => {
    setup("sending");
    expect(await sendScheduledNow(ID)).toMatchObject({ ok: false, error: { code: "not_found" } });
    const { rows } = setup("queued");
    sendRaw.mockRejectedValue(new MailError("auth_failed", "Recusado."));
    expect(await sendScheduledNow(ID)).toMatchObject({
      ok: false,
      error: { message: "Recusado." },
    });
    expect(rows[0]).toMatchObject({ status: "failed", reason: "Recusado." });
  });
});
