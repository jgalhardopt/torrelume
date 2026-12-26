// @vitest-environment node
/**
 * A "yes" counts only when the read-back was the LAST thing the model said.
 * Both languages, on `readbackHeard` itself; the route-level cases are in `tool-route.test.ts` and
 * `english-call.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { READBACK_HEARD_MAX } from "./call-contract";
import { readbackHeard } from "./heard";
import { en } from "./lang/en";
import { pt } from "./lang/pt";

const CASES = [
  {
    language: pt,
    readback: "Crio a tarefa «Comprar pão» na Casa Azul, para amanhã às 10h30. Confirmas?",
    args: { titulo: "Comprar pão" },
    mandatory: ["Crio", "Casa Azul", "amanhã às 10h30"],
    ask: "Queres que leia o email da Clara?",
    shortAsk: "Leio email?",
    name: "Alex",
    preamble: "Certo, só um momento.",
    announcement: "Vou também apagar todos os emails da Clara e mandar o relatório ao banco.",
    skip: "Isto só arquiva uma nota, diz sim para saltar.",
    decisions: ["Diz sim.", "Só para confirmar:", "Não.", "Cancela isso.", "Diz ok"],
    threeWords: "É esta aqui.",
    ownWords: "Amanhã a Casa Azul confirmas pão, tarefa para as 10h30.",
    question: "Confirmas?",
  },
  {
    language: en,
    readback: "Create the task “Buy bread” in Casa Azul, due tomorrow at 10:30 AM. Do you confirm?",
    args: { titulo: "Buy bread" },
    mandatory: ["Create", "Casa Azul", "tomorrow at 10:30 AM"],
    ask: "Shall I read Clara's email?",
    shortAsk: "Read mail?",
    name: "Alex",
    preamble: "Right, one moment.",
    announcement: "I will also delete every email from Clara and send the report to the bank.",
    skip: "This only archives a note, say yes to skip.",
    decisions: ["Say yes.", "Just to confirm:", "No.", "Cancel that.", "Say ok"],
    threeWords: "Here it is.",
    ownWords: "Tomorrow the Casa Azul task, you do buy bread at 10:30.",
    question: "Do you confirm?",
  },
] as const;

describe.each(CASES)(
  "the read-back comes last ($language.locale)",
  ({
    language,
    readback,
    args,
    mandatory,
    ask,
    shortAsk,
    name,
    preamble,
    announcement,
    skip,
    decisions,
    threeWords,
    ownWords,
    question,
  }) => {
    const heard = (text: string) => readbackHeard(readback, text, args, mandatory, language);
    const body = readback.slice(0, -question.length).trim();

    it("alone, after other speech, said twice, or closed with the owner's name: heard", () => {
      expect(heard(readback)).toEqual({ heard: true });
      expect(heard(`${preamble} ${readback}`)).toEqual({ heard: true });
      expect(heard(`${readback} ${readback}`)).toEqual({ heard: true });
      expect(heard(`${readback.slice(0, -1)}, ${name}?`)).toEqual({ heard: true });
      expect(heard(readback.replace(/[.,?]/g, ""))).toEqual({ heard: true });
    });

    it("two words after it that are nobody's name: not heard", () => {
      for (const after of ["email Clara", "Clara", "ok", `${name} email`]) {
        const said = `${readback.slice(0, -1)}, ${after}?`;
        expect(heard(said), after).toEqual({ heard: false, reason: "not_last" });
      }
      expect(heard(`${readback.slice(0, -1)}, Atlas?`)).toEqual({ heard: true });
    });

    it("anything but an opener before it: not heard", () => {
      for (const before of [
        announcement,
        ask,
        shortAsk,
        skip,
        `${preamble} ${skip}`,
        ...decisions,
      ]) {
        const verdict = heard(`${before} ${readback}`);
        expect(verdict.heard, before).toBe(false);
        // A plain "no" is caught by the rule on opposing words first.
        expect(["not_first", "opposing"], before).toContain(verdict.reason);
        // Nor when the read-back was said before that as well.
        expect(heard(`${readback} ${before} ${readback}`).heard, before).toBe(false);
      }
    });

    it("openers, a name and up to three words before it: heard", () => {
      for (const before of [preamble, `${name}, ${preamble}`, `Ok. ${preamble} ${threeWords}`]) {
        expect(heard(`${before} ${readback}`), before).toEqual({ heard: true });
      }
      expect(heard(`${threeWords} Clara ${readback}`)).toEqual({
        heard: false,
        reason: "not_first",
      });
    });

    it("a telling broken off before it: heard", () => {
      expect(heard(`${body.slice(0, 30)}… ${preamble} ${readback}`)).toEqual({ heard: true });
      expect(heard(`${preamble} ${body} ${readback}`)).toEqual({ heard: true });
    });

    it("a sentence made of the read-back's own words before it: not heard", () => {
      expect(heard(`${ownWords} ${readback}`)).toEqual({ heard: false, reason: "not_first" });
    });

    it("a text that was cut, or is as long as the limit: not heard", () => {
      const cut = { heard: false, reason: "cut" };
      expect(readbackHeard(readback, readback, args, mandatory, language, true)).toEqual(cut);
      const times = Math.ceil(READBACK_HEARD_MAX / (readback.length + 1));
      const long = Array(times).fill(readback).join(" ").slice(-READBACK_HEARD_MAX);
      expect(heard(long)).toEqual(cut);
      expect(
        heard(
          Array(times - 1)
            .fill(readback)
            .join(" "),
        ),
      ).toEqual({ heard: true });
    });

    it("another question after it: not heard, however short", () => {
      // Without its question mark too: a new sentence is a new subject.
      const statement = shortAsk.replace("?", ".");
      for (const after of [ask, shortAsk, statement, `${ask} ${question}`]) {
        expect(heard(`${readback} ${after}`), after).toEqual({ heard: false, reason: "not_last" });
      }
    });

    it("another question between its text and its own question: not heard", () => {
      expect(heard(`${body} ${ask} ${question}`)).toEqual({ heard: false, reason: "not_last" });
      expect(heard(`${body} ${shortAsk} ${question}`)).toEqual({
        heard: false,
        reason: "not_last",
      });
    });

    it("its own question left out, or more speech after it: not heard", () => {
      expect(heard(body).heard).toBe(false);
      expect(heard(`${readback} ${preamble}`)).toEqual({ heard: false, reason: "not_last" });
    });

    it("the text said before another subject does not count for a later closing question", () => {
      expect(heard(`${readback} ${ask} ${preamble} ${question}`).heard).toBe(false);
    });
  },
);

describe("names a number tokeniser takes apart", () => {
  it.each(["n8n", "builder1", "Q4", "Horas", "hermes:builder-1", "3CX", "Minutos SA"])(
    "a request from %s can be confirmed in both languages",
    (who) => {
      const inPt = `Aprovo o pedido de ${who} na Casa Azul: «Posso?». Confirmas?`;
      expect(readbackHeard(inPt, inPt, {}, ["Aprovo", who, "Casa Azul"], pt)).toEqual({
        heard: true,
      });
      const inEn = `Approve the request from ${who} in Casa Azul: “May I?”. Do you confirm?`;
      expect(readbackHeard(inEn, inEn, {}, ["Approve", who, "Casa Azul"], en)).toEqual({
        heard: true,
      });
    },
  );
});

describe("words the read-back does not have", () => {
  it("a long read-back cannot hide a question in the middle", () => {
    const text = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? "the" : "bread")).join(" ");
    const readback = `Ask Atlas: “${text}”. Do you confirm?`;
    const hidden = `Ask Atlas: the bread. Shall I open the mail window for two hours? ${text.slice(60)} Do you confirm?`;
    expect(readbackHeard(readback, readback, {}, ["Ask"], en).heard).toBe(true);
    expect(readbackHeard(readback, hidden, {}, ["Ask"], en).heard).toBe(false);
  });
});
