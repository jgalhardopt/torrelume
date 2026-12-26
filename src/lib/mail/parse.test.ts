/**
 * @vitest-environment node
 *
 * Raw MIME → MessageDetail (postal-mime + the sanitiser).
 */
import { describe, expect, it } from "vitest";

import {
  ALTERNATIVE,
  ENCODED_WORDS,
  LATIN1_BODY,
  PLAIN,
  PNG_1X1_BASE64,
  RELATED_CID,
  UTF8_BASE64_BODY,
  WITH_ATTACHMENT,
} from "./__fixtures__/messages";
import { MailError } from "./errors";
import { extractAttachment, parseMessage } from "./parse";

const ctx = { accountId: "acc-1", mailbox: "INBOX", uid: 7 };

describe("parseMessage", () => {
  it("reads a plain UTF-8 message", async () => {
    const m = await parseMessage(PLAIN, { ...ctx, seen: true });
    expect(m).toMatchObject({
      accountId: "acc-1",
      mailbox: "INBOX",
      uid: 7,
      messageId: "<plain-1@example.test>",
      subject: "Reunião amanhã",
      date: "2026-12-07T10:00:00.000Z",
      seen: true,
      flagged: false,
      sanitizedHtml: null,
      remoteImageCount: 0,
      attachments: [],
    });
    expect(m.from).toEqual([{ name: "Clara Silva", address: "clara@example.test" }]);
    expect(m.to).toEqual([{ name: "", address: "alex@example.test" }]);
    expect(m.text).toContain("Olá Alex,");
  });

  it("takes both parts of multipart/alternative and sanitises the HTML", async () => {
    const m = await parseMessage(ALTERNATIVE, ctx);
    expect(m.text?.trim()).toBe("Texto simples");
    expect(m.sanitizedHtml).not.toMatch(/<script|onclick|\ssrc=/i);
    expect(m.sanitizedHtml).toContain('data-remote-src="https://tracker.example.test/p.gif"');
    expect(m.remoteImageCount).toBe(1);
    expect(m.inReplyTo).toBe("<root@example.test>");
    expect(m.references).toEqual(["<root@example.test>", "<mid@example.test>"]);
  });

  it("lists an attachment without its bytes, and extracts it by index", async () => {
    const m = await parseMessage(WITH_ATTACHMENT, ctx);
    expect(m.attachments).toEqual([
      {
        index: 0,
        filename: "fatura.pdf",
        contentType: "application/pdf",
        size: 13,
        contentId: null,
        inline: false,
      },
    ]);
    expect(JSON.stringify(m)).not.toContain("PDF-1.4");
    const a = await extractAttachment(WITH_ATTACHMENT, 0);
    expect(a.filename).toBe("fatura.pdf");
    expect(a.content.toString()).toBe("%PDF-1.4 fake");
    await expect(extractAttachment(WITH_ATTACHMENT, 5)).rejects.toBeInstanceOf(MailError);
  });

  it("inlines a cid: image from multipart/related", async () => {
    const m = await parseMessage(RELATED_CID, ctx);
    expect(m.sanitizedHtml).toContain(`src="data:image/png;base64,${PNG_1X1_BASE64}"`);
    expect(m.remoteImageCount).toBe(0);
    expect(m.attachments[0]).toMatchObject({ contentId: "logo@example.test", inline: true });
  });

  it("lists inline parts the body does not show (Apple Mail sends every file inline)", async () => {
    const raw = [
      "From: Clara <clara@example.test>",
      "To: alex@example.test",
      "Subject: Fotos",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="B"',
      "",
      "--B",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Seguem as fotos.",
      "--B",
      "Content-Type: image/png; name=foto.png",
      "Content-Disposition: inline; filename=foto.png",
      "Content-Transfer-Encoding: base64",
      "Content-ID: <foto@apple.example.test>",
      "",
      PNG_1X1_BASE64,
      "--B",
      "Content-Type: application/pdf; name=contrato.pdf",
      "Content-Disposition: inline; filename=contrato.pdf",
      "Content-Transfer-Encoding: base64",
      "",
      PNG_1X1_BASE64,
      "--B--",
      "",
    ].join("\r\n");
    const m = await parseMessage(raw, ctx);
    expect(m.sanitizedHtml).toBeNull();
    // Neither is shown in the body, so both must be listed (downloadable, forwardable).
    expect(m.attachments.map((a) => [a.filename, a.inline])).toEqual([
      ["foto.png", false],
      ["contrato.pdf", false],
    ]);
  });

  it("an HTML body that does not reference a cid part still lists it", async () => {
    const raw = RELATED_CID.replace(/cid:logo@example\.test/gi, "cid:other@example.test");
    expect(raw).not.toBe(RELATED_CID);
    const m = await parseMessage(raw, ctx);
    expect(m.attachments[0]).toMatchObject({ contentId: "logo@example.test", inline: false });
  });

  it("decodes encoded-word headers (UTF-8 B and ISO-8859-1 Q)", async () => {
    const m = await parseMessage(ENCODED_WORDS, ctx);
    expect(m.subject).toBe("Orçamento nº 3");
    expect(m.from).toEqual([{ name: "Inês Conceito", address: "ines@example.test" }]);
    expect(m.date).toBeNull();
  });

  it("decodes a Latin-1 quoted-printable body", async () => {
    const m = await parseMessage(LATIN1_BODY, ctx);
    expect(m.text?.trim()).toBe("Olá, coração");
  });

  it("decodes a UTF-8 base64 body", async () => {
    const m = await parseMessage(UTF8_BASE64_BODY, ctx);
    expect(m.text?.trim()).toBe("Ação — €5 ✓");
  });

  it("accepts bytes as well as a string", async () => {
    const m = await parseMessage(Buffer.from(PLAIN, "utf8"), ctx);
    expect(m.subject).toBe("Reunião amanhã");
  });

  it("a body too heavy to sanitise is shown as text only", async () => {
    const heavy = [
      "From: a@x.example",
      "Subject: s",
      "MIME-Version: 1.0",
      "Content-Type: text/html; charset=utf-8",
      "",
      `<p>Hello</p>${"<b></p>".repeat(20_000)}`,
      "",
    ].join("\r\n");
    const started = performance.now();
    const m = await parseMessage(heavy, { accountId: "a", mailbox: "INBOX", uid: 1 });
    expect(m).toMatchObject({ sanitizedHtml: null, formattingOmitted: true, text: "Hello" });
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("an attachment name cannot reorder itself into another type", async () => {
    const raw = [
      "From: a@x.example",
      "Subject: s",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="b"',
      "",
      "--b",
      "Content-Type: application/octet-stream",
      `Content-Disposition: attachment; filename="=?utf-8?B?${Buffer.from("invoice\u202Efdp.exe").toString("base64")}?="`,
      "",
      "x",
      "--b--",
      "",
    ].join("\r\n");
    const m = await parseMessage(raw, { accountId: "a", mailbox: "INBOX", uid: 1 });
    expect(m.attachments[0]!.filename).toBe("invoicefdp.exe");
  });
});
