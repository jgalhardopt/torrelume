/**
 * Reply and forward builders.
 */
import { describe, expect, it } from "vitest";

import {
  bodyForForward,
  forwardSubject,
  quoteForReply,
  replyHeaders,
  replyRecipients,
  replySubject,
} from "./reply";

describe("replySubject / forwardSubject", () => {
  it.each([
    ["Orçamento", "Re: Orçamento"],
    ["Re: Orçamento", "Re: Orçamento"],
    ["RE: Orçamento", "Re: Orçamento"],
    ["Re: Re: RE: Orçamento", "Re: Orçamento"],
    ["Res: Orçamento", "Re: Orçamento"],
    ["Re[2]: Orçamento", "Re: Orçamento"],
    ["AW: Angebot", "Re: Angebot"],
    ["Fwd: Orçamento", "Re: Fwd: Orçamento"],
    ["  ", "Re:"],
  ])("reply to %j → %j", (input, expected) => {
    expect(replySubject(input)).toBe(expected);
  });

  it.each([
    ["Orçamento", "Fwd: Orçamento"],
    ["Fwd: Orçamento", "Fwd: Orçamento"],
    ["FW: Fwd: Orçamento", "Fwd: Orçamento"],
    ["Enc: Orçamento", "Fwd: Orçamento"],
    ["Re: Orçamento", "Fwd: Re: Orçamento"],
    ["", "Fwd:"],
  ])("forward %j → %j", (input, expected) => {
    expect(forwardSubject(input)).toBe(expected);
  });
});

describe("replyHeaders", () => {
  it("chains In-Reply-To and References without duplicates", () => {
    expect(replyHeaders({ messageId: "<c@x>", references: ["<a@x>", "<b@x>", "<a@x>"] })).toEqual({
      inReplyTo: "<c@x>",
      references: ["<a@x>", "<b@x>", "<c@x>"],
    });
  });

  it("keeps the root and the newest ids when the chain is long", () => {
    const refs = Array.from({ length: 30 }, (_, i) => `<${i}@x>`);
    const h = replyHeaders({ messageId: "<new@x>", references: refs });
    expect(h.references).toHaveLength(20);
    expect(h.references[0]).toBe("<0@x>");
    expect(h.references.at(-1)).toBe("<new@x>");
  });

  it("falls back to the parent's In-Reply-To when it has no References (RFC 5322 §3.6.4)", () => {
    expect(replyHeaders({ messageId: "<b@x>", references: [], inReplyTo: "<a@x>" })).toEqual({
      inReplyTo: "<b@x>",
      references: ["<a@x>", "<b@x>"],
    });
    // Only a single id is taken; References, when present, wins.
    expect(
      replyHeaders({ messageId: "<b@x>", references: [], inReplyTo: "<a@x> <z@x>" }).references,
    ).toEqual(["<b@x>"]);
    expect(
      replyHeaders({ messageId: "<b@x>", references: ["<r@x>"], inReplyTo: "<a@x>" }).references,
    ).toEqual(["<r@x>", "<b@x>"]);
  });

  it("has no In-Reply-To when the parent had no Message-ID", () => {
    expect(replyHeaders({ messageId: null, references: [] })).toEqual({ references: [] });
  });
});

describe("replyRecipients", () => {
  const parent = {
    from: [{ name: "Clara", address: "clara@example.test" }],
    replyTo: [],
    to: [
      { name: "Alex", address: "Alex@Example.test" },
      { name: "Tomas", address: "tomas@example.test" },
    ],
    cc: [
      { name: "", address: "clara@example.test" },
      { name: "", address: "eva@example.test" },
    ],
  };

  it("replies to the sender", () => {
    expect(replyRecipients(parent, ["alex@example.test"], false)).toEqual({
      to: ["clara@example.test"],
      cc: [],
    });
  });

  it("reply-all copies the others, never the account itself or the To again", () => {
    expect(replyRecipients(parent, ["alex@example.test"], true)).toEqual({
      to: ["clara@example.test"],
      cc: ["tomas@example.test", "eva@example.test"],
    });
  });

  it("honours Reply-To", () => {
    const r = replyRecipients(
      { ...parent, replyTo: [{ name: "", address: "list@example.test" }] },
      ["alex@example.test"],
      false,
    );
    expect(r.to).toEqual(["list@example.test"]);
  });

  it("answering one's own sent message goes to its recipients", () => {
    const sent = { ...parent, from: [{ name: "", address: "alex@example.test" }], cc: [] };
    expect(replyRecipients(sent, ["alex@example.test"], false).to).toEqual([
      "Alex@Example.test",
      "tomas@example.test",
    ]);
  });
});

describe("quoteForReply / bodyForForward", () => {
  const parent = {
    from: [{ name: "Clara", address: "clara@example.test" }],
    to: [{ name: "", address: "alex@example.test" }],
    cc: [],
    date: "2026-12-07T10:00:00.000Z",
    subject: "Orçamento",
    text: "Linha 1\r\n> antiga",
  };

  it("quotes every line under an attribution", () => {
    const q = quoteForReply(parent);
    expect(q).toContain("Clara <clara@example.test> escreveu:");
    expect(q).toContain("07/12/26");
    expect(q).toContain("> Linha 1\n>> antiga");
  });

  it("forwards with the original headers and text", () => {
    const f = bodyForForward(parent);
    expect(f).toContain("---------- Mensagem reencaminhada ----------");
    expect(f).toContain("De: Clara <clara@example.test>");
    expect(f).toContain("Assunto: Orçamento");
    expect(f).toContain("Para: alex@example.test");
    expect(f).not.toContain("Cc:");
    expect(f.endsWith("Linha 1\n> antiga")).toBe(true);
  });
});
