/**
 * @vitest-environment node
 *
 * Sending with nodemailer's transport mocked (MailComposer is real) and the IMAP append
 * mocked: the raw that is sent is the raw that is filed in Sent, Bcc only in the envelope.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MailError } from "./errors";
import type { MailCredentials, SendInput } from "./types";

const transport = {
  sendMail: vi.fn(),
  verify: vi.fn(async () => true),
  close: vi.fn(),
};
const createTransport = vi.fn((_opts: unknown) => transport);
vi.mock("nodemailer", () => ({ default: { createTransport } }));

const resolveMailHost = vi.fn(async (host: string) => ({
  address: "93.184.216.34",
  family: 4,
  servername: host,
}));
vi.mock("./net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./net")>()),
  resolveMailHost,
}));
const target = { address: "93.184.216.34", family: 4 as const, servername: "smtp.example.com" };

const appendToSent = vi.fn(async (_a: unknown, _raw: unknown) => ({ path: "Sent" }));
const verifyImap = vi.fn(async (_a: unknown) => {});
vi.mock("./imap", () => ({ appendToSent, verifyImap }));

const { buildRawMessage, sendMail, smtpOptions, verifySmtp } = await import("./smtp");
const { testConnection } = await import("./verify");

const account: MailCredentials = {
  id: "acc-1",
  label: "Studio",
  email: "alex@example.test",
  imapHost: "imap.example.com",
  imapPort: 993,
  imapTls: true,
  smtpHost: "smtp.example.com",
  smtpPort: 465,
  smtpTls: true,
  username: "alex@example.test",
  appendSent: true,
  sortOrder: 0,
  hasPassword: true,
  signatureHtml: null,
  fromName: null,
  password: "secret-pw",
};

const input: SendInput = {
  accountId: "acc-1",
  fromName: "Inês Conceito",
  to: ["clara@example.test"],
  cc: ["tomas@example.test"],
  bcc: ["hidden@example.test"],
  subject: "Re: Orçamento",
  text: "Olá Clara",
  inReplyTo: "<parent@example.test>",
  references: ["<root@example.test>", "<parent@example.test>"],
  attachments: [
    {
      filename: "nota.txt",
      contentType: "text/plain",
      contentBase64: Buffer.from("conteúdo").toString("base64"),
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  transport.sendMail.mockResolvedValue({ accepted: ["clara@example.test"], rejected: [] });
});

describe("smtpOptions", () => {
  it("implicit TLS on 465 with timeouts and no logger", () => {
    expect(smtpOptions(account, target)).toMatchObject({
      host: "93.184.216.34",
      servername: "smtp.example.com",
      tls: { servername: "smtp.example.com" },
      port: 465,
      secure: true,
      requireTLS: false,
      auth: { user: "alex@example.test", pass: "secret-pw" },
      logger: false,
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    });
  });

  it("STARTTLS is required when not implicit TLS", () => {
    expect(smtpOptions({ ...account, smtpTls: false, smtpPort: 587 }, target)).toMatchObject({
      secure: false,
      requireTLS: true,
    });
  });
});

describe("buildRawMessage", () => {
  it("puts Bcc in the envelope only and threads the reply", async () => {
    const built = await buildRawMessage(account, input);
    const raw = built.raw.toString();
    expect(built.envelope).toEqual({
      from: "alex@example.test",
      to: ["clara@example.test", "tomas@example.test", "hidden@example.test"],
    });
    expect(raw).not.toMatch(/^Bcc:/im);
    expect(raw).not.toContain("hidden@example.test");
    expect(raw).toMatch(/^In-Reply-To: <parent@example\.test>/m);
    expect(raw).toMatch(/^References: <root@example\.test> <parent@example\.test>/m);
    expect(raw).toMatch(/^From: =\?UTF-8\?.+\?= <alex@example\.test>/m);
    expect(raw).toContain("filename=nota.txt");
    expect(raw).toContain(`Message-ID: ${built.messageId}`);
  });

  it("ADR-0028: HTML goes out as multipart/alternative with the text twin, with or without files", async () => {
    const withFiles = (
      await buildRawMessage(account, { ...input, html: "<p><strong>Olá</strong></p>" })
    ).raw.toString();
    expect(withFiles).toMatch(/Content-Type: multipart\/mixed/i);
    expect(withFiles).toMatch(/Content-Type: multipart\/alternative/i);
    expect(withFiles).toMatch(/Content-Type: text\/plain/i);
    expect(withFiles).toMatch(/Content-Type: text\/html/i);
    const plain = (
      await buildRawMessage(account, {
        ...input,
        attachments: [],
        html: "<p><strong>Olá</strong></p>",
      })
    ).raw.toString();
    expect(plain).toMatch(/^Content-Type: multipart\/alternative/im);
    expect(plain).not.toMatch(/multipart\/mixed/i);
  });

  it("ADR-0028 D3: a draft may have no recipient, keeps its Bcc and carries the torrelume marker", async () => {
    const empty = await buildRawMessage(
      account,
      { ...input, to: [], cc: [], bcc: [] },
      { draft: true },
    );
    expect(empty.raw.toString()).toMatch(/^X-Torrelume-Draft: 1/m);
    const withBcc = (await buildRawMessage(account, input, { draft: true })).raw.toString();
    expect(withBcc).toMatch(/^Bcc: hidden@example\.test/im);
    await expect(buildRawMessage(account, { ...input, to: [], cc: [], bcc: [] })).rejects.toThrow();
    expect((await buildRawMessage(account, input)).raw.toString()).not.toMatch(
      /^X-Torrelume-Draft/im,
    );
  });

  it("keeps unusual but valid addresses in the envelope", async () => {
    const to = ["o'neil+tag@sub.example.test", "josé@example.test", "a_b-c=d@example.test"];
    const built = await buildRawMessage(account, { ...input, to, cc: [], bcc: [] });
    expect(built.envelope.to).toEqual(to);
  });

  it("strips line breaks from the subject (no header injection)", async () => {
    const built = await buildRawMessage(account, {
      ...input,
      subject: "Olá\r\nBcc: evil@example.test",
    });
    expect(built.raw.toString()).not.toMatch(/^Bcc:/im);
  });

  it.each([
    [{ to: [], cc: [], bcc: [] }, "invalid"],
    [{ to: ["not-an-address"] }, "invalid"],
    [{ to: ["a@example.test, b@example.test"] }, "invalid"],
    [{ to: ["a@example.test\r\nBcc: x@example.test"] }, "invalid"],
    // nodemailer 11 would leave the second address out of the envelope and send to the first.
    [{ to: ["a@example.test", "ana(@example.test"] }, "invalid"],
    [{ cc: ["rui]@example.test"] }, "invalid"],
    [{ bcc: ["rui@example.test)"] }, "invalid"],
    [
      { attachments: [{ filename: "x", contentType: "a/b", contentBase64: "!!notbase64" }] },
      "invalid",
    ],
    [
      {
        attachments: [
          {
            filename: "big",
            contentType: "a/b",
            contentBase64: Buffer.alloc(21 * 1024 * 1024).toString("base64"),
          },
        ],
      },
      "too_large",
    ],
  ])("refuses %j", async (patch, code) => {
    await expect(buildRawMessage(account, { ...input, ...patch })).rejects.toMatchObject({ code });
  });
});

describe("sendMail", () => {
  it("sends the raw with the envelope, then appends the same raw to Sent", async () => {
    const r = await sendMail(account, input);
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "93.184.216.34",
        servername: "smtp.example.com",
        secure: true,
      }),
    );
    const sent = transport.sendMail.mock.calls[0]![0] as { raw: Buffer; envelope: unknown };
    expect(sent.envelope).toEqual({
      from: "alex@example.test",
      to: ["clara@example.test", "tomas@example.test", "hidden@example.test"],
    });
    expect(appendToSent).toHaveBeenCalledWith(account, sent.raw);
    expect(transport.close).toHaveBeenCalled();
    expect(r).toMatchObject({
      accepted: ["clara@example.test"],
      rejected: [],
      appended: true,
      appendError: null,
    });
    expect(r.messageId).toMatch(/^<.+@example\.test>$/);
  });

  it("does not append when the account says so (Gmail)", async () => {
    const r = await sendMail({ ...account, appendSent: false }, input);
    expect(appendToSent).not.toHaveBeenCalled();
    expect(r.appended).toBe(false);
  });

  it("a failed append is not a failed send", async () => {
    appendToSent.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ETIMEDOUT" }));
    const r = await sendMail(account, input);
    expect(r).toMatchObject({
      appended: false,
      appendError: "O servidor de correio não respondeu a tempo.",
    });
  });

  it("a failed send throws a MailError, closes the transport and appends nothing", async () => {
    transport.sendMail.mockRejectedValueOnce(
      Object.assign(new Error("Invalid login"), { code: "EAUTH", responseCode: 535 }),
    );
    await expect(sendMail(account, input)).rejects.toMatchObject({ code: "auth_failed" });
    expect(transport.close).toHaveBeenCalled();
    expect(appendToSent).not.toHaveBeenCalled();
  });

  it("refuses a message for another account", async () => {
    await expect(sendMail(account, { ...input, accountId: "other" })).rejects.toMatchObject({
      code: "invalid",
    });
    expect(transport.sendMail).not.toHaveBeenCalled();
  });
});

describe("SMTP host and port guard", () => {
  it("a blocked host never creates a transport", async () => {
    resolveMailHost.mockRejectedValueOnce(new MailError("host_blocked", "x"));
    await expect(sendMail(account, input)).rejects.toMatchObject({ code: "host_blocked" });
    expect(createTransport).not.toHaveBeenCalled();
    expect(transport.sendMail).not.toHaveBeenCalled();
  });

  it("a port outside 465/587/25 never creates a transport", async () => {
    await expect(verifySmtp({ ...account, smtpPort: 6379 })).rejects.toMatchObject({
      code: "invalid",
    });
    expect(resolveMailHost).not.toHaveBeenCalled();
    expect(createTransport).not.toHaveBeenCalled();
  });

  it("the server's own words never reach the error message", async () => {
    transport.sendMail.mockRejectedValueOnce(
      Object.assign(new Error("550 internal relay 10.0.0.5 says no"), {
        code: "EENVELOPE",
        responseCode: 550,
        responseText: "internal relay 10.0.0.5 says no",
      }),
    );
    const err = await sendMail(account, input).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "server_error" });
    expect((err as Error).message).not.toContain("10.0.0.5");
  });
});

describe("verifySmtp / testConnection", () => {
  it("verify closes the transport", async () => {
    await verifySmtp(account);
    expect(transport.verify).toHaveBeenCalled();
    expect(transport.close).toHaveBeenCalled();
  });

  it("reports IMAP and SMTP separately and never throws", async () => {
    verifyImap.mockRejectedValueOnce(
      Object.assign(new Error("no"), { authenticationFailed: true }),
    );
    const r = await testConnection(account);
    expect(r.imap).toMatchObject({ ok: false, code: "auth_failed" });
    expect(r.smtp).toEqual({ ok: true });
    expect(JSON.stringify(r)).not.toContain("secret-pw");
  });
});

describe("the real nodemailer (no mock)", () => {
  it("sends exactly the built raw, with the envelope carrying the Bcc", async () => {
    const real = await vi.importActual<typeof import("nodemailer")>("nodemailer");
    const stream = real.default.createTransport({ streamTransport: true, buffer: true });
    const built = await buildRawMessage(account, input);
    const info = await stream.sendMail({ envelope: built.envelope, raw: built.raw });
    expect(Buffer.isBuffer(info.message) && info.message.equals(built.raw)).toBe(true);
    expect(info.envelope).toEqual({
      from: "alex@example.test",
      to: ["clara@example.test", "tomas@example.test", "hidden@example.test"],
    });
  });
});
