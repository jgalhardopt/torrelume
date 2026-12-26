import { describe, expect, it } from "vitest";

import {
  isMailMarker,
  isSubstantiveTurn,
  MAIL_MARKER_MAX,
  mailMarker,
  redactTurns,
  type TranscriptTurn,
} from "./redact";

describe("mailMarker / isMailMarker (ADR-0029 A1 (1))", () => {
  it("keeps sender and subject, never the body", () => {
    const marker = mailMarker(2, [
      { from: "Contabilista", subject: "Fatura" },
      { from: "Tomas", subject: null },
    ]);
    expect(marker).toBe(
      "[Atlas leu 2 emails — Contabilista: «Fatura»; Tomas — texto não guardado]",
    );
    expect(isMailMarker(marker)).toBe(true);
  });

  it("is one line, without separators from the input, and never over 1000 characters", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      from: `Remetente; ${i}\n[x]`,
      subject: "Assunto «muito» comprido ".repeat(10),
    }));
    const marker = mailMarker(40, many);
    expect(marker.length).toBeLessThanOrEqual(MAIL_MARKER_MAX);
    expect(marker).toContain("; …");
    expect(isMailMarker(marker)).toBe(true);
  });

  it("says one email in the singular", () => {
    expect(mailMarker(1, [])).toBe("[Atlas leu 1 email — texto não guardado]");
  });

  it("refuses anything but the whole marker", () => {
    const ok = "[Atlas leu 1 email — texto não guardado]";
    expect(isMailMarker("Bom dia Alex, segue a fatura.")).toBe(false);
    expect(isMailMarker(`${ok} Bom dia Alex, segue a fatura.`)).toBe(false);
    expect(isMailMarker(`${ok}\nBom dia`)).toBe(false);
    expect(isMailMarker(`Lido: ${ok}`)).toBe(false);
    const long = `[Atlas leu 13 emails — ${Array.from({ length: 13 }, () => "a".repeat(80)).join("; ")} — texto não guardado]`;
    expect(long.length).toBeGreaterThan(MAIL_MARKER_MAX);
    expect(isMailMarker(long)).toBe(false);
  });
});

describe("redactTurns (docs/02 §11.4)", () => {
  const T = Date.parse("2026-12-11T10:00:00Z"); // server clock: the poll handed the mail over
  const MAIL =
    "Bom dia Alex, segue em anexo a fatura de novembro no valor de 1230 euros, com vencimento a 20 de dezembro.";
  const marker = mailMarker(1, [{ from: "Contabilista", subject: "Fatura" }]);
  const delivery = { handoffId: "h-mail", marker, servedAt: T, text: MAIL };
  const at = (ms: number) => new Date(T + ms).toISOString();
  const turn = (seq: number, role: "user" | "atlas", text: string, ms: number): TranscriptTurn => ({
    seq,
    role,
    text,
    at: at(ms),
  });
  const redacted = { text: marker, handoff_id: "h-mail", redacted: true };

  const call = [
    turn(1, "user", "Lê-me o correio do contabilista.", -20_000),
    turn(2, "atlas", "Vou ver o correio.", -18_000),
    turn(
      3,
      "atlas",
      "Ele pede que pagues a fatura de novembro até dia vinte, são mil e tal euros.",
      2_000,
    ),
    turn(4, "atlas", "Queres que responda?", 6_000),
    turn(5, "user", "Marca uma reunião com o Tomas amanhã às dez.", 9_000),
    turn(6, "atlas", "Marquei a reunião com o Tomas para amanhã às 10h.", 11_000),
  ];

  describe("the tool timeline", () => {
    it("redacts a paraphrased mail turn, and every Atlas turn until Alex's next substantive turn", () => {
      const out = redactTurns(call, [delivery], { skewMs: 0 });
      expect(out[2]).toEqual({ ...call[2], ...redacted });
      expect(out[3]).toMatchObject(redacted);
    });

    it("keeps an unrelated Atlas turn after a substantive user turn, and the turns before the hand-over", () => {
      const out = redactTurns(call, [delivery], { skewMs: 0 });
      expect(out[5]).toEqual(call[5]);
      expect(out[0]).toEqual(call[0]);
      expect(out[1]).toEqual(call[1]);
      expect(out[4]).toEqual(call[4]);
    });

    it.each(["Sim.", "Continua.", "Hm, e depois?", "Ok, pois, certo.", "sim sim continua"])(
      "a backchannel %j does not close the window",
      (backchannel) => {
        const turns = [
          turn(1, "atlas", "O contabilista manda a fatura.", 1_000),
          turn(2, "user", backchannel, 4_000),
          turn(3, "atlas", "Também diz que o pagamento pode ser feito por transferência.", 6_000),
        ];
        expect(redactTurns(turns, [delivery], { skewMs: 0 })[2]).toMatchObject(redacted);
      },
    );

    it("a user turn whose time cannot be read does not close the window", () => {
      const turns = [
        turn(1, "atlas", "O contabilista manda a fatura.", 1_000),
        { ...turn(2, "user", "Marca uma reunião com o Tomas amanhã.", 4_000), at: "not a date" },
        turn(3, "atlas", "E pede para confirmares a morada fiscal.", 6_000),
      ];
      expect(redactTurns(turns, [delivery], { skewMs: 0 })[2]).toMatchObject(redacted);
    });

    it("corrects the browser's clock by the measured skew", () => {
      const behind = call.map((t) => ({
        ...t,
        at: new Date(Date.parse(t.at) - 120_000).toISOString(),
      }));
      const out = redactTurns(behind, [delivery], { skewMs: 120_000 });
      expect(out[2]).toMatchObject(redacted);
      expect(out[5]?.text).toBe(call[5]?.text);
    });

    it("covers jitter just before the hand-over with the guard", () => {
      const early = [turn(1, "atlas", "O contabilista diz que…", -3_000)];
      expect(redactTurns(early, [delivery], { skewMs: 0 })[0]).toMatchObject(redacted);
    });

    it("treats an Atlas turn with an unreadable time as inside the window", () => {
      const bad = [{ ...turn(1, "atlas", "Ele pede o pagamento.", 0), at: "not a date" }];
      expect(redactTurns(bad, [delivery], { skewMs: 0 })[0]).toMatchObject(redacted);
    });
  });

  describe("the content backstop (whole call)", () => {
    it("redacts an Atlas turn quoting the mail after a substantive user turn", () => {
      const turns = [
        ...call,
        turn(
          7,
          "atlas",
          "Como dizia o email: a fatura de novembro no valor de 1230 euros vence dia 20.",
          60_000,
        ),
      ];
      expect(redactTurns(turns, [delivery], { skewMs: 0 })[6]).toMatchObject(redacted);
    });

    it("redacts a quote even before the hand-over, ignoring case, accents and punctuation", () => {
      const early = [turn(1, "atlas", "SEGUE EM ANEXO A FATURA, DE NOVEMBRO!", -600_000)];
      expect(redactTurns(early, [delivery], { skewMs: 0 })[0]).toMatchObject(redacted);
    });

    it("keeps a turn that shares fewer than 6 words in a row", () => {
      const short = [...call, turn(7, "atlas", "A fatura de novembro já está paga.", 600_000)];
      expect(redactTurns(short, [delivery], { skewMs: 0 })[6]).toEqual(short[6]);
    });
  });

  it("ignores the browser's tags: no tag redacts, no missing tag spares", () => {
    const tagged = [
      { ...turn(1, "atlas", "Tens duas reuniões amanhã.", -60_000), handoff_id: "h-mail" },
    ];
    expect(redactTurns(tagged, [delivery], { skewMs: 0 })[0]).toEqual(
      turn(1, "atlas", "Tens duas reuniões amanhã.", -60_000),
    );
    expect(redactTurns(call, [], { skewMs: 0 })).toEqual(call);
  });
});

describe("isSubstantiveTurn", () => {
  it.each(["Marca uma reunião com o Tomas.", "Lê o próximo email por favor"])(
    "%j is substantive",
    (t) => {
      expect(isSubstantiveTurn(t)).toBe(true);
    },
  );
  it.each([
    "sim",
    "continua",
    "e depois?",
    "hm, ok, pois",
    "Não, obrigado.",
    "",
    "certo, sim, isso",
  ])("%j is not", (t) => {
    expect(isSubstantiveTurn(t)).toBe(false);
  });
});
