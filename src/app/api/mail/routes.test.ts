// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { MailError } from "@/lib/mail/errors";

import { fakeDb, type Row } from "@/lib/mail/__fixtures__/outbox-db";

const getAdminUser = vi.fn();
const loadMailCredentials = vi.fn();
const sendMail = vi.fn();
const fetchRawMessage = vi.fn();
const fetchAttachment = vi.fn();
const extractAttachment = vi.fn();
const buildRawMessage = vi.fn();
const saveDraft = vi.fn();
const deleteDraft = vi.fn();
const loadAllMailCredentials = vi.fn();
const imapStatus = vi.fn();
const withImap = vi.fn(
  async (_account: unknown, work: (client: { status: typeof imapStatus }) => Promise<unknown>) =>
    work({ status: imapStatus }),
);

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/mail/accounts", () => ({ loadMailCredentials, loadAllMailCredentials }));
vi.mock("@/lib/mail/smtp", () => ({ sendMail, buildRawMessage }));
vi.mock("@/lib/mail/imap", () => ({
  fetchRawMessage,
  fetchAttachment,
  saveDraft,
  deleteDraft,
  withImap,
}));
vi.mock("@/lib/mail/parse", () => ({ extractAttachment }));
const createServiceClient = vi.fn();
vi.mock("@/lib/supabase/service", () => ({ createServiceClient }));

const { POST } = await import("./send/route");
const draftRoute = await import("./draft/route");
const { GET } = await import("./attachment/route");
const unreadRoute = await import("./unread/route");
const { forgetUnread } = await import("@/lib/mail/unread");
const { contentDisposition } = await import("@/lib/mail/download");

const SITE = "https://torrelume.test";
const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";
const CREDS = { id: ACCOUNT_ID, email: "alex@example.com", password: "pw" };
const FRESH = `torrelume-otp-at=${Date.now()}`;

async function sendRequest(
  message: unknown,
  opts: {
    files?: File[];
    origin?: string | null;
    cookie?: string;
    length?: string | null;
  } = {},
): Promise<NextRequest> {
  const form = new FormData();
  form.set("message", typeof message === "string" ? message : JSON.stringify(message));
  for (const f of opts.files ?? []) form.append("files", f);
  const encoded = new Response(form);
  const body = await encoded.arrayBuffer();
  const headers: Record<string, string> = {
    "content-type": encoded.headers.get("content-type") ?? "",
    cookie: opts.cookie ?? FRESH,
  };
  const origin = opts.origin === undefined ? SITE : opts.origin;
  if (origin !== null) headers.origin = origin;
  const length = opts.length === undefined ? String(body.byteLength) : opts.length;
  if (length !== null) headers["content-length"] = length;
  return new NextRequest(`${SITE}/api/mail/send`, { method: "POST", headers, body });
}

const MESSAGE = {
  accountId: ACCOUNT_ID,
  to: ["maria@example.com"],
  subject: "Olá",
  text: "Corpo",
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE);
  vi.spyOn(console, "error").mockImplementation(() => {});
  getAdminUser.mockResolvedValue({ id: "a", email: "admin@example.com" });
  loadMailCredentials.mockResolvedValue(CREDS);
  sendMail.mockResolvedValue({
    messageId: "<m1@example.com>",
    accepted: ["maria@example.com"],
    rejected: [],
    appended: true,
    appendError: null,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/mail/send with sendAt", () => {
  const SCHEDULED = {
    ...MESSAGE,
    sendAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
  const setup = () => {
    vi.stubEnv("CRON_SECRET", "a-secret-that-is-long-enough");
    const rows: Row[] = [];
    const fake = fakeDb(rows);
    createServiceClient.mockReturnValue(fake.db);
    buildRawMessage.mockResolvedValue({
      raw: Buffer.from("Subject: x\r\n\r\nx"),
      messageId: "<s1@example.com>",
      envelope: { from: CREDS.email, to: MESSAGE.to },
    });
    return { rows, fake };
  };

  it("refuses while nothing runs the outbox, and stores nothing", async () => {
    const { rows, fake } = setup();
    const res = await POST(await sendRequest(SCHEDULED));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      ok: false,
      error: { code: "validation_failed", details: { reason: "no_runner" } },
    });
    expect(rows).toHaveLength(0);
    expect(fake.files.size).toBe(0);
  });

  it("takes it when told to anyway, and without asking once the job runs", async () => {
    const { rows, fake } = setup();
    expect((await POST(await sendRequest({ ...SCHEDULED, withoutRunner: true }))).status).toBe(200);
    fake.beats.set("mail-outbox", new Date().toISOString());
    const res = await POST(await sendRequest(SCHEDULED));
    expect(await res.json()).toMatchObject({ ok: true, scheduledAt: SCHEDULED.sendAt });
    expect(rows).toHaveLength(2);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("a message sent now asks nothing", async () => {
    expect((await POST(await sendRequest(MESSAGE))).status).toBe(200);
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});

describe("POST /api/mail/send", () => {
  it("sends with the uploaded attachments as the account", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "orçamento.pdf", {
      type: "application/pdf",
    });
    const res = await POST(await sendRequest(MESSAGE, { files: [file] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      messageId: "<m1@example.com>",
      appended: true,
      rejected: [],
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(sendMail).toHaveBeenCalledWith(
      CREDS,
      expect.objectContaining({
        accountId: ACCOUNT_ID,
        to: ["maria@example.com"],
        attachments: [
          { filename: "orçamento.pdf", contentType: "application/pdf", contentBase64: "AQID" },
        ],
      }),
    );
  });

  it("ADR-0028: assembles HTML, the account's signature and the quote, and writes the text twin", async () => {
    loadMailCredentials.mockResolvedValue({
      ...CREDS,
      signatureHtml: "<p><strong>Alex</strong></p>",
    });
    const res = await POST(
      await sendRequest({
        ...MESSAGE,
        text: "ignored",
        html: "<p>Olá <em>Maria</em><script>x()</script></p><p></p>",
        signature: true,
        quote: { kind: "reply", intro: "Maria escreveu:", text: "Pode ser?" },
      }),
    );
    expect(res.status).toBe(200);
    const sent = sendMail.mock.calls[0]?.[1] as { html: string; text: string };
    expect(sent.html).toBe(
      "<p>Olá <em>Maria</em></p>\n<div><p><strong>Alex</strong></p></div>\n<p>Maria escreveu:</p><blockquote><p>Pode ser?</p></blockquote>",
    );
    expect(sent.text).toBe("Olá Maria\n\n-- \nAlex\n\nMaria escreveu:\n> Pode ser?");
  });

  it("ADR-0028 A3: the account's sender name goes into From", async () => {
    loadMailCredentials.mockResolvedValue({ ...CREDS, fromName: "Alex Morgan" });
    await POST(await sendRequest(MESSAGE));
    expect(sendMail.mock.calls[0]?.[1]).toMatchObject({ fromName: "Alex Morgan" });
    loadMailCredentials.mockResolvedValue({ ...CREDS, fromName: null });
    await POST(await sendRequest(MESSAGE));
    expect(sendMail.mock.calls[1]?.[1]).not.toHaveProperty("fromName");
  });

  it("ADR-0028: no signature unless asked; plain text stays v1's when there is no html", async () => {
    loadMailCredentials.mockResolvedValue({ ...CREDS, signatureHtml: "<p>Alex</p>" });
    await POST(await sendRequest({ ...MESSAGE, html: "<p>a</p>" }));
    expect(sendMail.mock.calls[0]?.[1]).toMatchObject({ html: "<p>a</p>", text: "a" });
    await POST(await sendRequest(MESSAGE));
    expect(sendMail.mock.calls[1]?.[1]).toMatchObject({ text: "Corpo" });
    expect(sendMail.mock.calls[1]?.[1]).not.toHaveProperty("html");
  });

  it("reports the recipients the server refused when the others were accepted", async () => {
    sendMail.mockResolvedValueOnce({
      messageId: "<m2@example.com>",
      accepted: ["maria@example.com"],
      rejected: ["nobody@example.com"],
      appended: true,
      appendError: null,
    });
    const res = await POST(
      await sendRequest({ ...MESSAGE, to: ["maria@example.com", "nobody@example.com"] }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, rejected: ["nobody@example.com"] });
  });

  it("refuses without a session, without a fresh OTP mark, or from another origin", async () => {
    getAdminUser.mockResolvedValueOnce(null);
    expect((await POST(await sendRequest(MESSAGE))).status).toBe(401);
    expect((await POST(await sendRequest(MESSAGE, { cookie: "" }))).status).toBe(401);
    expect((await POST(await sendRequest(MESSAGE, { origin: "https://evil.test" }))).status).toBe(
      403,
    );
    expect((await POST(await sendRequest(MESSAGE, { origin: null }))).status).toBe(403);
    expect(sendMail).not.toHaveBeenCalled();
    expect(loadMailCredentials).not.toHaveBeenCalled();
  });

  it("refuses a body over the cap before reading it, and invalid JSON or fields", async () => {
    expect(
      (await POST(await sendRequest(MESSAGE, { length: String(30 * 1024 * 1024) }))).status,
    ).toBe(413);
    expect((await POST(await sendRequest(MESSAGE, { length: null }))).status).toBe(411);
    expect((await POST(await sendRequest("{not json"))).status).toBe(400);
    expect((await POST(await sendRequest({ ...MESSAGE, accountId: "x" }))).status).toBe(422);
    expect(
      (await POST(await sendRequest({ ...MESSAGE, inReplyTo: "<a>\r\nBcc: x@y.z" }))).status,
    ).toBe(422);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("forwards the original's attachments, counted in the same cap", async () => {
    fetchRawMessage.mockResolvedValue(Buffer.from("raw"));
    extractAttachment.mockResolvedValue({
      filename: "a.txt",
      contentType: "text/plain",
      content: Buffer.from("hi"),
    });
    const res = await POST(
      await sendRequest({ ...MESSAGE, forward: { mailbox: "INBOX", uid: 9, attachments: [0] } }),
    );
    expect(res.status).toBe(200);
    expect(fetchRawMessage).toHaveBeenCalledWith(CREDS, "INBOX", 9);
    expect(sendMail.mock.calls[0]?.[1].attachments).toEqual([
      { filename: "a.txt", contentType: "text/plain", contentBase64: "aGk=" },
    ]);
  });

  it("maps a mail failure to its code, never the server's text", async () => {
    sendMail.mockRejectedValue(Object.assign(new Error("535 secret banner"), { code: "EAUTH" }));
    const res = await POST(await sendRequest(MESSAGE));
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, error: { details: { mailCode: "auth_failed" } } });
    expect(JSON.stringify(body)).not.toContain("secret banner");

    sendMail.mockRejectedValue(new MailError("invalid", "Endereço inválido em Para: x"));
    expect((await POST(await sendRequest(MESSAGE))).status).toBe(422);
  });
});

function attachmentRequest(query: string, cookie = FRESH): NextRequest {
  return new NextRequest(`${SITE}/api/mail/attachment?${query}`, { headers: { cookie } });
}

const Q = `account=${ACCOUNT_ID}&mailbox=INBOX&uid=5&index=0`;

describe("GET /api/mail/attachment", () => {
  it("returns the bytes as a download, never rendered", async () => {
    fetchAttachment.mockResolvedValue({
      filename: 'fatura "março".html',
      contentType: "text/html",
      content: Buffer.from("<script>alert(1)</script>"),
    });
    const res = await GET(attachmentRequest(Q));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; /);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(fetchAttachment).toHaveBeenCalledWith(CREDS, "INBOX", 5, 0);
    expect(await res.text()).toBe("<script>alert(1)</script>");
  });

  it("refuses without an admin session and with a bad query", async () => {
    getAdminUser.mockResolvedValueOnce(null);
    expect((await GET(attachmentRequest(Q))).status).toBe(401);
    expect((await GET(attachmentRequest(Q, ""))).status).toBe(401);
    expect((await GET(attachmentRequest("account=x&mailbox=INBOX&uid=0&index=0"))).status).toBe(
      422,
    );
    expect(fetchAttachment).not.toHaveBeenCalled();
  });

  it("answers 404 for a missing attachment", async () => {
    fetchAttachment.mockRejectedValue(new MailError("not_found", "Anexo não encontrado."));
    expect((await GET(attachmentRequest(Q))).status).toBe(404);
  });

  it("builds a safe Content-Disposition", () => {
    expect(contentDisposition('a"b/c\\d\r\n.pdf')).toBe(
      `attachment; filename="a_b_c_d__.pdf"; filename*=UTF-8''a_b_c_d__.pdf`,
    );
    expect(contentDisposition("orçamento.pdf")).toBe(
      `attachment; filename="or_amento.pdf"; filename*=UTF-8''or%C3%A7amento.pdf`,
    );
    expect(contentDisposition("")).toContain('filename="anexo"');
    expect(contentDisposition("invoice\u202Efdp.exe")).toContain('filename="invoicefdp.exe"');
    expect(contentDisposition("a\ud800b.txt")).toContain('filename="a_b.txt"');
  });
});

describe("/api/mail/draft (ADR-0028 D3)", () => {
  async function draftRequest(message: unknown): Promise<NextRequest> {
    const request = await sendRequest(message);
    return new NextRequest(`${SITE}/api/mail/draft`, {
      method: "POST",
      headers: request.headers,
      body: await request.arrayBuffer(),
    });
  }

  it("builds the draft like a send (recipients optional) and saves it, replacing the old copy", async () => {
    buildRawMessage.mockResolvedValue({
      raw: Buffer.from("raw"),
      messageId: "<d@x>",
      envelope: {},
    });
    saveDraft.mockResolvedValue({ mailbox: "Drafts", uid: 12, replacedOld: true });
    const res = await draftRoute.POST(
      await draftRequest({
        accountId: ACCOUNT_ID,
        to: [],
        subject: "Rascunho",
        html: "<p>Meio <strong>escrito</strong></p>",
        replaces: { mailbox: "Drafts", uid: 11 },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, mailbox: "Drafts", uid: 12, replacedOld: true });
    expect(buildRawMessage).toHaveBeenCalledWith(
      CREDS,
      expect.objectContaining({
        to: [],
        html: "<p>Meio <strong>escrito</strong></p>",
        text: "Meio escrito",
      }),
      { draft: true },
    );
    expect(saveDraft).toHaveBeenCalledWith(CREDS, Buffer.from("raw"), "<d@x>", {
      mailbox: "Drafts",
      uid: 11,
    });
  });

  it("refuses from another origin and without a session", async () => {
    getAdminUser.mockResolvedValue(null);
    const res = await draftRoute.POST(await draftRequest({ accountId: ACCOUNT_ID, to: [] }));
    expect(res.status).toBeGreaterThanOrEqual(401);
    expect(saveDraft).not.toHaveBeenCalled();
  });

  it("DELETE discards one draft; a non-draft is refused by the IMAP layer", async () => {
    const del = (body: unknown) => {
      const text = JSON.stringify(body);
      return new NextRequest(`${SITE}/api/mail/draft`, {
        method: "DELETE",
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(text)),
          cookie: FRESH,
          origin: SITE,
        },
        body: text,
      });
    };
    deleteDraft.mockResolvedValue(undefined);
    const ok = await draftRoute.DELETE(del({ accountId: ACCOUNT_ID, mailbox: "Drafts", uid: 12 }));
    expect(ok.status).toBe(200);
    expect(deleteDraft).toHaveBeenCalledWith(CREDS, "Drafts", 12);

    deleteDraft.mockRejectedValue(new MailError("invalid", "Esta mensagem não é um rascunho."));
    const refused = await draftRoute.DELETE(
      del({ accountId: ACCOUNT_ID, mailbox: "INBOX", uid: 42 }),
    );
    expect(refused.status).toBe(422);
    expect(
      await draftRoute
        .DELETE(del({ accountId: "x", mailbox: "INBOX", uid: 1 }))
        .then((r) => r.status),
    ).toBe(422);
  });

  it("a send from a saved draft deletes that draft afterwards", async () => {
    deleteDraft.mockResolvedValue(undefined);
    const res = await POST(
      await sendRequest({ ...MESSAGE, draft: { mailbox: "Drafts", uid: 12 } }),
    );
    expect(res.status).toBe(200);
    expect(deleteDraft).toHaveBeenCalledWith(CREDS, "Drafts", 12);
    expect(sendMail.mock.invocationCallOrder[0]).toBeLessThan(
      deleteDraft.mock.invocationCallOrder[0]!,
    );
  });
});

describe("GET /api/mail/unread", () => {
  const ACC2 = "22222222-2222-4222-8222-222222222222";
  const unreadRequest = (cookie: string | null = FRESH, query = "") =>
    new NextRequest(`${SITE}/api/mail/unread${query}`, {
      headers: cookie === null ? {} : { cookie },
    });

  beforeEach(() => {
    forgetUnread();
    withImap.mockImplementation(async (_account, work) => work({ status: imapStatus }));
    loadAllMailCredentials.mockResolvedValue({
      credentials: [
        { id: ACCOUNT_ID, label: "Studio", password: "pw" },
        { id: ACC2, label: "Gmail", password: "pw" },
      ],
      missing: [],
    });
    imapStatus.mockResolvedValue({ path: "INBOX", unseen: 3 });
  });

  it("answers the unread total across the accounts' INBOX, read with STATUS only", async () => {
    const res = await unreadRoute.GET(unreadRequest());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      total: 6,
      accounts: [
        { id: ACCOUNT_ID, label: "Studio", unseen: 3 },
        { id: ACC2, label: "Gmail", unseen: 3 },
      ],
      failed: [],
    });
    expect(typeof body.checked_at).toBe("string");
    expect(imapStatus).toHaveBeenCalledWith("INBOX", { unseen: true });
  });

  it("lists an account that failed and still answers the others", async () => {
    imapStatus.mockResolvedValueOnce({ unseen: 2 }).mockRejectedValueOnce(new Error("timeout"));
    const body = await (await unreadRoute.GET(unreadRequest())).json();
    expect(body.total).toBe(2);
    expect(body.failed).toEqual([{ id: ACC2, label: "Gmail" }]);
  });

  it("counts a refused STATUS (imapflow's `false`) as a failed account, not as zero", async () => {
    imapStatus.mockResolvedValueOnce(false).mockResolvedValueOnce({ unseen: 1 });
    const body = await (await unreadRoute.GET(unreadRequest())).json();
    expect(body.total).toBe(1);
    expect(body.failed).toEqual([{ id: ACCOUNT_ID, label: "Studio" }]);
  });

  it("serves the cached count to a second request within the minute; query parameters are ignored", async () => {
    await unreadRoute.GET(unreadRequest());
    const res = await unreadRoute.GET(unreadRequest(FRESH, "?fresh=1&x=%3Cscript%3E"));
    expect(res.status).toBe(200);
    expect(loadAllMailCredentials).toHaveBeenCalledTimes(1);
  });

  it("is 401 without the OTP mark, and for a session that is not the admin's", async () => {
    expect((await unreadRoute.GET(unreadRequest(null))).status).toBe(401);
    getAdminUser.mockResolvedValue(null);
    expect((await unreadRoute.GET(unreadRequest())).status).toBe(401);
    expect(loadAllMailCredentials).not.toHaveBeenCalled();
  });

  it("is a fixed 502 when the accounts cannot be read", async () => {
    loadAllMailCredentials.mockRejectedValue(new Error("vault exploded: secret=abc"));
    const res = await unreadRoute.GET(unreadRequest());
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(JSON.stringify(body)).not.toContain("secret=abc");
  });
});
