import { describe, expect, it } from "vitest";

import { isAffirmed, normaliseTurn } from "./affirm";

describe("normaliseTurn", () => {
  it("drops accents, case and punctuation", () => {
    expect(normaliseTurn("  Está bem!! ")).toBe("esta bem");
    expect(normaliseTurn("Não, pára.")).toBe("nao para");
    expect(normaliseTurn("Avança…")).toBe("avanca");
  });
});

describe("isAffirmed (docs/02 §11.2)", () => {
  it.each([
    "sim",
    "Sim.",
    "SIM!",
    "confirmo",
    "Pode.",
    "podes",
    "Avança",
    "força",
    "ok",
    "Okay!",
    "Está bem.",
    "isso",
    "Sim, sim.",
    "Sim, confirmo.",
    "ok, podes",
  ])("affirms %j", (turn) => {
    expect(isAffirmed(turn)).toBe(true);
  });

  it.each([
    // a negation anywhere, even inside an otherwise affirmative turn
    "não",
    "Sim, não espera.",
    "sim nao",
    "Sim... espera.",
    "Cancela.",
    "ok, cancela isso",
    "Pára!",
    // ADR-0029 A1 (6): "para" stays a no, even as a preposition; a false no costs one more "sim"
    "sim, para amanhã",
    // not the whole turn
    "acho que sim",
    "sim, mas às 11",
    "simplesmente",
    "talvez",
    "obrigado",
    // nothing said
    "",
    "   ",
    "...",
  ])("refuses %j", (turn) => {
    expect(isAffirmed(turn)).toBe(false);
  });

  it("refuses a missing turn", () => {
    expect(isAffirmed(null)).toBe(false);
    expect(isAffirmed(undefined)).toBe(false);
  });
});
