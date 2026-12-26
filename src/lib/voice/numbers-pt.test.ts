// @vitest-environment node
/**
 * The pt-PT number normaliser behind the read-back check, with the real-API probe pair of
 * 12 Dec 2026, and Lisbon wall times in tool arguments across a DST change.
 */
import { describe, expect, it } from "vitest";

import { readbackHeard } from "./heard";
import { buildSystemInstruction } from "./instruction";
import { numbersIn, numberTokens } from "./numbers-pt";
import { TOOL_DECLARATIONS, TOOL_SCHEMAS, asWallTime } from "./tools/registry";
import { createMemoryCallStore } from "./memory-store";
import { utcOffset } from "./time";
import { buildReadback } from "./tools/readback";

describe("numberTokens (pt-PT)", () => {
  const same = (a: string, b: string) => expect(numberTokens(a)).toEqual(numberTokens(b));

  it("cardinals in words become digits", () => {
    expect(numbersIn("dois mil e vinte e seis")).toEqual(["2026"]);
    expect(numbersIn("duzentos e cinquenta")).toEqual(["250"]);
    expect(numbersIn("dois mil quatrocentos e cinquenta")).toEqual(["2450"]);
    expect(numbersIn("cento e um")).toEqual(["101"]);
    expect(numbersIn("cem")).toEqual(["100"]);
    expect(numbersIn("mil")).toEqual(["1000"]);
    expect(numbersIn("dezanove, vinte e uma, trinta")).toEqual(["19", "21", "30"]);
    expect(numbersIn("duas tarefas")).toEqual(["2"]);
    expect(numbersIn("zero")).toEqual(["0"]);
  });

  it("clock forms: e meia, e (um) quarto, um quarto para as, meio-dia, meia-noite, e trinta", () => {
    same("amanhã às dez e meia", "amanhã às 10h30");
    same("às dez e um quarto", "às 10h15");
    same("às dez e quarto", "às 10:15");
    same("um quarto para as onze", "10h45");
    same("às dez e trinta", "às 10h30");
    same("ao meio-dia", "ao 12h");
    same("à meia-noite", "à 0h");
    same("10 horas e 30 minutos", "10h30");
    same("10.30", "10h30");
    same("09h05", "9:05");
  });

  it("dates and ordinal days", () => {
    same("onze de dezembro de dois mil e vinte e seis", "11 de dezembro de 2026");
    same("primeiro de janeiro", "1 de janeiro");
  });

  it("amounts: digits, words, thousands dot, euro sign", () => {
    same("2450 €", "dois mil quatrocentos e cinquenta euros");
    same("2.450 euros", "2450 €");
    expect(numbersIn("trinta minutos")).toEqual(["30"]);
  });

  it("units are dropped only inside a clock expression: 30 minutos never matches 30 horas", () => {
    expect(numberTokens("30 minutos")).not.toEqual(numberTokens("30 horas"));
    expect(numberTokens("trinta minutos")).toEqual(["30", "min"]);
    expect(numberTokens("30 horas")).toEqual(["30", "hora"]);
    same("10h30", "dez e meia");
    same("às 15h", "às quinze horas");
    same("10 horas e 30 minutos", "10:30");
    expect(numberTokens("durante 10 minutos")).not.toEqual(numberTokens("durante 10 horas"));
  });

  it("digit strings stay strings: phone zeros kept, long runs exact", () => {
    expect(numbersIn("liga para 0912345678")).toEqual(["0912345678"]);
    expect(numbersIn("id 12345678901234567")).toEqual(["12345678901234567"]);
    expect(numbersIn("910 000 002")).toEqual(["910", "000", "002"]);
    expect(numbersIn("às 09h05")).toEqual(["9", "5"]);
  });

  it("an 'e' joins only where the grammar allows it", () => {
    expect(numbersIn("vinte e cinco")).toEqual(["25"]);
    expect(numbersIn("dez e trinta")).toEqual(["10", "30"]);
    expect(numbersIn("cinco e seis")).toEqual(["5", "6"]);
  });
});

describe("pairs heard by the live API", () => {
  it("«dez e meia» heard for «10h30» is heard", () => {
    const readback =
      "Crio a tarefa «Ligar ao contabilista» na Casa Azul, para amanhã às 10h30. Confirmas?";
    const heard =
      "Crio a tarefa «Ligar ao contabilista» na Casa Azul, para amanhã às dez e meia. Confirmas?";
    expect(readbackHeard(readback, heard, {}, ["Crio", "Casa Azul", "amanhã às 10h30"])).toEqual({
      heard: true,
    });
    // …but another time is still not.
    expect(
      readbackHeard(readback, heard.replace("dez e meia", "onze e meia"), {}, [
        "Crio",
        "Casa Azul",
        "amanhã às 10h30",
      ]).heard,
    ).toBe(false);
  });

  it("a date, minutes and an amount said in words are heard", () => {
    expect(
      readbackHeard(
        "Marco o evento «Visita», sexta, 11 de dezembro de 2026 às 9h até sexta, 11 de dezembro de 2026 às 10h. Isto envia um convite por email. Confirmas?",
        "Marco o evento Visita, sexta, onze de dezembro de dois mil e vinte e seis às nove até sexta, onze de dezembro de dois mil e vinte e seis às dez. Isto envia um convite por email. Confirmas?",
        {},
        ["Marco", "sexta, 11 de dezembro de 2026 às 9h até sexta, 11 de dezembro de 2026 às 10h"],
      ).heard,
    ).toBe(true);
    const mail = "Permito ao Atlas ler só os cabeçalhos de Gmail, durante 30 minutos. Confirmas?";
    expect(
      readbackHeard(
        mail,
        "Permito ao Atlas ler só os cabeçalhos de Gmail, durante trinta minutos. Confirmas?",
        {},
        ["Permito", "só os cabeçalhos", "Gmail", "30 minutos"],
      ).heard,
    ).toBe(true);
    const note = "Escrevo uma nota na Casa Azul: «Orçamento de 2450 €». Confirmas?";
    expect(
      readbackHeard(
        note,
        "Escrevo uma nota na Casa Azul: orçamento de dois mil quatrocentos e cinquenta euros. Confirmas?",
        {},
        ["Escrevo", "uma nota", "Casa Azul"],
      ).heard,
    ).toBe(true);
  });
});

describe("Lisbon wall time in tool arguments (DST)", () => {
  it("no offset or Z is Lisbon wall time; an explicit offset stays", () => {
    // Winter: Lisbon = UTC.
    expect(asWallTime("2026-12-13T10:30:00Z")).toBe("2026-12-13T10:30:00.000Z");
    expect(asWallTime("2026-12-13T10:30")).toBe("2026-12-13T10:30:00.000Z");
    // Summer: Lisbon = UTC+1, so 10:30 Lisbon is 09:30 UTC.
    expect(asWallTime("2027-07-01T10:30:00Z")).toBe("2027-07-01T09:30:00.000Z");
    expect(asWallTime("2027-07-01T10:30")).toBe("2027-07-01T09:30:00.000Z");
    // The spring-forward day: 10:30 is after the change (UTC+1).
    expect(asWallTime("2027-03-28T10:30Z")).toBe("2027-03-28T09:30:00.000Z");
    expect(asWallTime("2027-07-01T10:30:00+01:00")).toBe("2027-07-01T10:30:00+01:00");
    expect(asWallTime("2027-07-01")).toBe("2027-07-01");
  });

  it("the parsed arguments carry the true instant, and the read-back says the Lisbon time", async () => {
    const parsed = TOOL_SCHEMAS.criar_tarefa.parse({
      titulo: "Ligar",
      prazo: "2027-07-02T10:30:00Z",
    });
    expect(parsed.prazo).toBe("2027-07-02T09:30:00.000Z");
    // The same time sent twice in two spellings hashes the same (the confirm binds the parsed output).
    expect(TOOL_SCHEMAS.criar_tarefa.parse({ titulo: "Ligar", prazo: "2027-07-02T10:30" })).toEqual(
      parsed,
    );
    const store = createMemoryCallStore();
    const r = await buildReadback("criar_tarefa", parsed, {
      store,
      callId: "c",
      now: new Date("2027-07-01T12:00:00Z"),
    });
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.text).toContain("amanhã às 10h30");
    const event = TOOL_SCHEMAS.criar_evento.parse({
      titulo: "Visita",
      inicio: "2027-07-02T10:00",
      fim: "2027-07-02T11:00Z",
    });
    expect(event).toMatchObject({
      inicio: "2027-07-02T09:00:00.000Z",
      fim: "2027-07-02T10:00:00.000Z",
    });
    const talk = TOOL_SCHEMAS.registar_conversa.parse({
      kind: "meeting",
      occurred_at: "2027-07-02T15:00",
      ai_summary: { assunto: "a", o_que_se_falou: "b" },
      contact_ids: ["50000000-0000-4000-8000-000000000001"],
    });
    expect(talk.occurred_at).toBe("2027-07-02T14:00:00.000Z");
  });

  it("the declarations and the instruction say Lisbon time with no offset, and the current offset", () => {
    const prazo = (
      TOOL_DECLARATIONS.find((d) => d.name === "criar_tarefa")!.parameters!.properties as Record<
        string,
        { description?: string }
      >
    ).prazo!;
    expect(prazo.description).toContain("hora de Lisboa, sem fuso");
    expect(utcOffset(new Date("2026-12-11T12:00:00Z"))).toBe("+00:00");
    expect(utcOffset(new Date("2027-07-01T12:00:00Z"))).toBe("+01:00");
    expect(
      buildSystemInstruction({ now: new Date("2027-07-01T12:00:00Z"), projects: [] }),
    ).toContain("hora de Lisboa (UTC+01:00). Nas ferramentas, as horas são de Lisboa, sem fuso");
  });
});
