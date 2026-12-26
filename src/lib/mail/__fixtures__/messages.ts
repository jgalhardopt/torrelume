/**
 * MIME fixtures for the Correio unit tests. Synthetic messages, example.test domains only.
 * Lines are joined with CRLF as on the wire.
 */
const crlf = (lines: string[]) => lines.join("\r\n");

export const PLAIN = crlf([
  "From: Clara Silva <clara@example.test>",
  "To: alex@example.test",
  "Subject: Reunião amanhã",
  "Date: Mon, 07 Dec 2026 10:00:00 +0000",
  "Message-ID: <plain-1@example.test>",
  "MIME-Version: 1.0",
  "Content-Type: text/plain; charset=utf-8",
  "Content-Transfer-Encoding: 8bit",
  "",
  "Olá Alex,",
  "a reunião é às 10h.",
]);

export const ALTERNATIVE = crlf([
  "From: Loja <news@example.test>",
  "To: alex@example.test",
  "Subject: Promo",
  "Date: Mon, 07 Dec 2026 11:00:00 +0000",
  "Message-ID: <alt-1@example.test>",
  "In-Reply-To: <root@example.test>",
  "References: <root@example.test> <mid@example.test>",
  "MIME-Version: 1.0",
  'Content-Type: multipart/alternative; boundary="b1"',
  "",
  "--b1",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Texto simples",
  "--b1",
  "Content-Type: text/html; charset=utf-8",
  "",
  '<p onclick="steal()">Olá <img src="https://tracker.example.test/p.gif"><script>alert(1)</script></p>',
  "--b1--",
  "",
]);

export const WITH_ATTACHMENT = crlf([
  "From: clara@example.test",
  "To: alex@example.test",
  "Subject: Fatura",
  "Date: Mon, 07 Dec 2026 12:00:00 +0000",
  "Message-ID: <att-1@example.test>",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="m1"',
  "",
  "--m1",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Segue a fatura.",
  "--m1",
  'Content-Type: application/pdf; name="fatura.pdf"',
  'Content-Disposition: attachment; filename="fatura.pdf"',
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from("%PDF-1.4 fake").toString("base64"),
  "--m1--",
  "",
]);

// A 1×1 transparent PNG.
export const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

export const RELATED_CID = crlf([
  "From: clara@example.test",
  "To: alex@example.test",
  "Subject: Logo",
  "Message-ID: <cid-1@example.test>",
  "MIME-Version: 1.0",
  'Content-Type: multipart/related; boundary="r1"',
  "",
  "--r1",
  "Content-Type: text/html; charset=utf-8",
  "",
  '<p><img src="cid:logo@example.test" alt="logo"></p>',
  "--r1",
  "Content-Type: image/png",
  "Content-ID: <logo@example.test>",
  "Content-Disposition: inline",
  "Content-Transfer-Encoding: base64",
  "",
  PNG_1X1_BASE64,
  "--r1--",
  "",
]);

export const ENCODED_WORDS = crlf([
  "From: =?UTF-8?B?SW7DqnMgQ29uY2VpdG8=?= <ines@example.test>",
  "To: clara@example.test",
  "Subject: =?ISO-8859-1?Q?Or=E7amento_n=BA_3?=",
  "Message-ID: <enc-1@example.test>",
  "MIME-Version: 1.0",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "ok",
]);

export const LATIN1_BODY = crlf([
  "From: clara@example.test",
  "To: alex@example.test",
  "Subject: latin1",
  "Message-ID: <latin1-1@example.test>",
  "MIME-Version: 1.0",
  "Content-Type: text/plain; charset=iso-8859-1",
  "Content-Transfer-Encoding: quoted-printable",
  "",
  "Ol=E1, cora=E7=E3o",
]);

export const UTF8_BASE64_BODY = crlf([
  "From: clara@example.test",
  "To: alex@example.test",
  "Subject: utf8",
  "Message-ID: <utf8-1@example.test>",
  "MIME-Version: 1.0",
  "Content-Type: text/plain; charset=utf-8",
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from("Ação — €5 ✓", "utf8").toString("base64"),
]);
