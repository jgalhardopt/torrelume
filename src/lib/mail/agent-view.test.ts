/**
 * @vitest-environment node
 *
 * ADR-0026 D4 — what Atlas gets from a message.
 */
import { describe, expect, it } from "vitest";

import { AGENT_TEXT_MAX_CHARS, agentContent, agentHeaders, plainText } from "./agent-view";
import { fenceSafe, fenceUntrusted } from "./fence";
import type { MessageDetail, MessageSummary } from "./types";

const summary: MessageSummary = {
  accountId: "acc",
  mailbox: "INBOX",
  uid: 3,
  messageId: "<a@b>",
  from: [{ name: "Clara\r\nBcc: x", address: "clara@example.test" }],
  to: [],
  subject: "Olá mundo",
  date: "2026-12-09T09:00:00.000Z",
  receivedAt: "2026-12-09T09:00:01.000Z",
  seen: true,
  flagged: false,
  hasAttachments: true,
  size: 999,
  snippet: "never handed out",
};

const detail = (over: Partial<MessageDetail>): MessageDetail => ({
  accountId: "acc",
  mailbox: "INBOX",
  uid: 3,
  messageId: null,
  inReplyTo: null,
  references: [],
  from: [],
  to: [],
  cc: [],
  bcc: [],
  replyTo: [],
  subject: "",
  date: null,
  seen: false,
  flagged: false,
  text: null,
  sanitizedHtml: null,
  attachments: [],
  remoteImageCount: 0,
  ...over,
});

describe("agentHeaders", () => {
  it("the D4 header fields only, one line each", () => {
    const h = agentHeaders(summary);
    expect(Object.keys(h).sort()).toEqual(
      [
        "account_id",
        "date",
        "flagged",
        "folder",
        "from",
        "has_attachments",
        "message_id",
        "received_at",
        "seen",
        "subject",
        "to",
        "uid",
      ].sort(),
    );
    expect(h.from[0]!.name).toBe("Clara Bcc: x");
    expect(h.subject).toBe("Olá mundo");
  });
});

describe("agentContent", () => {
  it("cuts the text at 20 000 characters and says so", () => {
    const long = "a".repeat(AGENT_TEXT_MAX_CHARS + 50);
    const c = agentContent(detail({ text: long }), agentHeaders(summary));
    expect(c.text_chars).toBe(AGENT_TEXT_MAX_CHARS);
    expect(c.text_truncated).toBe(true);
    expect(c.text_fenced).toBe(fenceUntrusted("a".repeat(AGENT_TEXT_MAX_CHARS)));
  });

  it("an HTML-only message becomes plain text (no tags)", () => {
    expect(plainText(detail({ sanitizedHtml: "<p>Olá <b>Alex</b></p><p>Até já</p>" }))).toBe(
      "Olá Alex\n\nAté já",
    );
  });

  it("incoming HTML: no CSS, script or data: URI, and table cells stay apart", () => {
    const html =
      "<style>.x{color:red}</style><table><tr><td>Fatura</td><td>120 €</td></tr><tr><td>IVA</td><td>23 %</td></tr></table>" +
      '<p>Ver <a href="https://ex.test/">aqui</a></p><img src="data:image/png;base64,AAAA">';
    const text = plainText(detail({ sanitizedHtml: html }));
    expect(text).toContain("Fatura 120 €");
    expect(text).toContain("IVA 23 %");
    expect(text).toContain("Ver aqui (https://ex.test/)");
    expect(text).not.toMatch(/color|data:|<|>/);
  });

  it("no body is an empty fence", () => {
    expect(agentContent(detail({}), agentHeaders(summary)).text_fenced).toBe(
      "```email-nao-confiavel\n\n```",
    );
  });
});

describe("fenceSafe", () => {
  it("breaks every run of three backticks or tildes", () => {
    expect(fenceSafe("a ``` b ~~~~ c").match(/```|~~~/g)).toBeNull();
  });
});
