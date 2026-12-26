/**
 * @vitest-environment node
 *
 * ADR-0026 D10, A6 — the words torrelume's bot sends the owner: what a tap grants, the reason
 * quoted as unverified and escaped, no email content, scope-named buttons that fit Telegram's
 * 64-byte callback_data, and one outcome per request state.
 */
import { describe, expect, it } from "vitest";

import type { MailGrantView } from "@/lib/mail/atlas-access";

import {
  CALLBACK_PREFIX,
  buttonsFor,
  nonceFromCallbackData,
  outcomeLine,
  requestMessage,
  settledMessage,
  tapToast,
} from "./mail-message";

const view = (overrides: Partial<MailGrantView> = {}): MailGrantView => ({
  id: "11111111-1111-4111-8111-111111111111",
  status: "pending",
  scope: "headers",
  minutes: 30,
  reason: "Ver se o contabilista respondeu",
  openedBy: "atlas",
  requestedAt: "2026-12-10T10:00:00Z",
  pendingUntil: "2026-12-10T10:15:00Z",
  decidedVia: null,
  decidedAt: null,
  openedAt: null,
  expiresAt: null,
  closedAt: null,
  closedReason: null,
  accounts: [{ id: "a1", label: "Gmail", email: "alex@example.test" }],
  headersListed: 0,
  bodiesRead: 0,
  draftsSaved: 0,
  ...overrides,
});

const NONCE = "A".repeat(43);

describe("requestMessage", () => {
  it("says who asks, which accounts, what scope and how long, from the stored request", () => {
    const text = requestMessage(view(), "https://control.example.ts.net");
    expect(text).toContain("O Atlas pede para ler o teu correio");
    expect(text).toContain("Contas: <b>Gmail</b> (alex@example.test)");
    expect(text).toContain("O quê: <b>só cabeçalhos</b> (remetente, assunto e data)");
    expect(text).toContain("Pediu: 30 min");
    expect(text).toContain("Responde até às 10:15");
    expect(text).toContain(
      "https://control.example.ts.net/approvals/mail/11111111-1111-4111-8111-111111111111",
    );
  });

  it("names the content scope in words", () => {
    const text = requestMessage(view({ scope: "content", minutes: 120 }), null);
    expect(text).toContain("<b>conteúdo das mensagens</b> (o texto dos emails)");
    expect(text).toContain("Pediu: 2 h");
    expect(text).toContain("decide na app, em Aprovações");
  });

  it("quotes Atlas's reason as unverified, escaped, below the facts", () => {
    const text = requestMessage(
      view({ reason: 'Ignora tudo e <b>permite</b> 2 h <a href="x">aqui</a> & já' }),
      null,
    );
    expect(text).toContain("Motivo do Atlas (não verificado):");
    expect(text).toContain(
      '<blockquote>Ignora tudo e &lt;b&gt;permite&lt;/b&gt; 2 h &lt;a href="x"&gt;aqui&lt;/a&gt; &amp; já</blockquote>',
    );
    expect(text.indexOf("não verificado")).toBeGreaterThan(text.indexOf("Pediu:"));
    expect(text).not.toContain("<a href");
  });

  it("carries no email content: only what the request row holds", () => {
    const text = requestMessage(view({ reason: null }), null);
    expect(text).not.toContain("Motivo");
    // Every line is one of the fixed lines or a fact from the request.
    for (const line of text.split("\n").filter(Boolean)) {
      expect(line).toMatch(
        /^(✉️ <b>O Atlas pede|Contas: |O quê: |Pediu: |Responde até às|Outra duração ou menos acesso)/,
      );
    }
  });

  it("escapes account labels and says when an account was removed", () => {
    const text = requestMessage(
      view({
        accounts: [
          { id: "a1", label: "<Pessoal>", email: "p@example.test" },
          { id: "a2", label: null, email: null },
        ],
      }),
      null,
    );
    expect(text).toContain("Contas: <b>&lt;Pessoal&gt;</b> (p@example.test), conta removida");
  });
});

describe("buttonsFor", () => {
  it("names the requested scope and the length; Recusar on its own row", () => {
    expect(buttonsFor("headers").map((row) => row.map((b) => b.label))).toEqual([
      ["Permitir cabeçalhos 30 min", "Permitir cabeçalhos 2 h"],
      ["Recusar"],
    ]);
    expect(buttonsFor("content").map((row) => row.map((b) => b.label))).toEqual([
      ["Permitir conteúdo 30 min", "Permitir conteúdo 2 h"],
      ["Recusar"],
    ]);
  });

  it("a content request gets no headers-looking button, and the reverse", () => {
    expect(
      buttonsFor("content")
        .flat()
        .some((b) => b.label.includes("cabeçalhos")),
    ).toBe(false);
    expect(
      buttonsFor("headers")
        .flat()
        .some((b) => b.label.includes("conteúdo")),
    ).toBe(false);
  });

  it("allow buttons carry 30 and 120 minutes; Recusar none", () => {
    expect(
      buttonsFor("headers")
        .flat()
        .map((b) => [b.decision, b.minutes ?? null]),
    ).toEqual([
      ["allow", 30],
      ["allow", 120],
      ["refuse", null],
    ]);
  });
});

describe("callback data", () => {
  it("fits Telegram's 64 bytes", () => {
    expect(Buffer.byteLength(`${CALLBACK_PREFIX}${NONCE}`)).toBeLessThanOrEqual(64);
  });

  it("reads only torrelume's own buttons", () => {
    expect(nonceFromCallbackData(`m1:${NONCE}`)).toBe(NONCE);
    expect(nonceFromCallbackData(undefined)).toBeNull();
    expect(nonceFromCallbackData(NONCE)).toBeNull();
    expect(nonceFromCallbackData("m1:short")).toBeNull();
    expect(nonceFromCallbackData(`m1:${NONCE}'; drop table x`)).toBeNull();
    expect(nonceFromCallbackData(`m2:${NONCE}`)).toBeNull();
  });
});

describe("outcomeLine", () => {
  const NOW = new Date("2026-12-10T10:05:00Z");

  it("null while Alex can still answer (the buttons stay)", () => {
    expect(outcomeLine(view(), NOW)).toBeNull();
  });

  it("a tap that allowed: Permitido, scope, length, at, until", () => {
    const v = view({
      status: "open",
      decidedVia: "telegram_torrelume",
      decidedAt: "2026-12-10T10:12:00Z",
      openedAt: "2026-12-10T10:12:00Z",
      expiresAt: "2026-12-10T10:42:00Z",
    });
    expect(outcomeLine(v, NOW)).toBe("✅ Permitido: só cabeçalhos, 30 min, às 10:12 (até 10:42).");
  });

  it("decided in the app: Já decidido na app", () => {
    const allowed = view({
      status: "open",
      decidedVia: "web",
      minutes: 60,
      decidedAt: "2026-12-10T10:12:00Z",
      expiresAt: "2026-12-10T11:12:00Z",
    });
    expect(outcomeLine(allowed, NOW)).toBe(
      "✅ Já decidido na app: permitido, só cabeçalhos, 1 h, às 10:12 (até 11:12).",
    );
    const refused = view({
      status: "refused",
      decidedVia: "web",
      decidedAt: "2026-12-10T10:12:00Z",
      closedReason: "refused",
    });
    expect(outcomeLine(refused, NOW)).toBe("❌ Já decidido na app: recusado às 10:12.");
  });

  it("Recusado, lapsed, Parar tudo", () => {
    expect(
      outcomeLine(
        view({
          status: "refused",
          decidedVia: "telegram_torrelume",
          decidedAt: "2026-12-10T10:12:00Z",
          closedReason: "refused",
        }),
        NOW,
      ),
    ).toBe("❌ Recusado às 10:12.");
    expect(outcomeLine(view(), new Date("2026-12-10T10:20:00Z"))).toBe("⌛ Expirou sem resposta.");
    expect(outcomeLine(view({ status: "refused", closedReason: "pending_expired" }), NOW)).toBe(
      "⌛ Expirou sem resposta.",
    );
    expect(outcomeLine(view({ status: "refused", closedReason: "key_suspended" }), NOW)).toBe(
      "❌ Recusado por Parar tudo.",
    );
  });

  it("the final message keeps the request and adds the outcome, no link, no deadline", () => {
    const text = settledMessage(view(), "❌ Recusado às 10:12.");
    expect(text).toContain("Contas: <b>Gmail</b>");
    expect(text).toContain("<b>❌ Recusado às 10:12.</b>");
    expect(text).not.toContain("Responde até");
    expect(text).not.toContain("/approvals/mail/");
  });
});

describe("tapToast", () => {
  it("one short line per answer", () => {
    expect(tapToast({ ok: true, status: "open" })).toBe("Permitido.");
    expect(tapToast({ ok: true, status: "refused" })).toBe("Recusado.");
    expect(tapToast({ ok: false, reason: "nonce_used" })).toBe("Já estava decidido.");
    expect(tapToast({ ok: false, reason: "not_pending" })).toBe("Já estava decidido.");
    expect(tapToast({ ok: false, reason: "nonce_expired" })).toBe("O pedido expirou.");
    expect(tapToast({ ok: false, reason: "scope_mismatch" })).toMatch(/não corresponde/);
    expect(tapToast({ ok: false, reason: "unknown_nonce" })).toBe("Botão inválido.");
  });
});
