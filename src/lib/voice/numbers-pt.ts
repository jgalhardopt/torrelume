/**
 * Pt-PT numbers in words → digits, for the read-back check (`heard.ts`). Gemini Live's
 * output transcription writes what the voice SAID: «amanhã às dez e meia», «onze de dezembro de dois
 * mil e vinte e seis», «dois mil quatrocentos e cinquenta euros». The read-back says "10h30",
 * "2026", "2450 €". Both sides go through `numberTokens` before matching, so the same quantity is the
 * same tokens. Pure, deterministic.
 *
 *   - cardinals: zero … dezanove, vinte … noventa [e unit], cem / cento … novecentos [e …], mil;
 *     "um"/"uma" and "dois"/"duas" are 1 and 2. "dois mil e vinte e seis" → 2026,
 *     "duzentos e cinquenta" → 250. An "e" joins only where the grammar allows it (hundreds e tens
 *     e units, tens e unit, mil e group), so «dez e trinta» stays two numbers: 10 30.
 *   - clock: «dez e meia» → 10 30, «dez e (um) quarto» → 10 15, «um quarto para as onze» → 10 45,
 *     «meio-dia» → 12, «meia-noite» → 0. Units are canonical tokens ("h"/"hora(s)" → `hora`,
 *     "minuto(s)"/"min" → `min`) and are dropped only inside a clock expression
 *     (`<0-23> hora [e] <0-59> [min]`): "10 horas e 30" → 10 30, "10h30" → 10 30, "15h" → 15; but
 *     «30 minutos» → 30 min and «30 horas» → 30 hora never match. An "e" between two numbers is
 *     dropped; "10:30" / "10.30" → 10 30.
 *   - ordinal day: «primeiro de» → 1.
 *   - amounts: "€", "euro", "euros" → "eur"; a thousands dot ("2.450") is joined.
 *   - digit strings stay strings: a leading zero is dropped only from a 1–2 digit part ("09" → 9),
 *     so phone numbers, ids and long runs compare exactly (never through a float).
 */
import type { NumberOptions } from "./lang/types";
import { normaliseTurn } from "./normalise";

const UNITS: Readonly<Record<string, number>> = {
  zero: 0,
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
};
const TEENS: Readonly<Record<string, number>> = {
  dez: 10,
  onze: 11,
  doze: 12,
  treze: 13,
  catorze: 14,
  quatorze: 14,
  quinze: 15,
  dezasseis: 16,
  dezesseis: 16,
  dezassete: 17,
  dezessete: 17,
  dezoito: 18,
  dezanove: 19,
  dezenove: 19,
};
const TENS: Readonly<Record<string, number>> = {
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  cinquenta: 50,
  sessenta: 60,
  setenta: 70,
  oitenta: 80,
  noventa: 90,
};
const HUNDREDS: Readonly<Record<string, number>> = {
  cento: 100,
  duzentos: 200,
  duzentas: 200,
  trezentos: 300,
  trezentas: 300,
  quatrocentos: 400,
  quatrocentas: 400,
  quinhentos: 500,
  quinhentas: 500,
  seiscentos: 600,
  seiscentas: 600,
  setecentos: 700,
  setecentas: 700,
  oitocentos: 800,
  oitocentas: 800,
  novecentos: 900,
  novecentas: 900,
};
/** Unit words → their canonical token (dropped later only inside a clock expression). */
const UNIT: Readonly<Record<string, "hora" | "min">> = {
  h: "hora",
  hora: "hora",
  horas: "hora",
  minuto: "min",
  minutos: "min",
  min: "min",
};
const EURO = new Set(["eur", "euro", "euros"]);

const isDigits = (w: string | undefined): boolean => w !== undefined && /^\d+$/.test(w);
/** A digit string as a token: leading zeros off only for 1–2 digits; never through a float. */
const digitToken = (w: string): string => (w.length <= 2 ? String(Number(w)) : w);
const upTo = (w: string | undefined, max: number): boolean =>
  w !== undefined && /^\d{1,2}$/.test(w) && Number(w) <= max;

/** One group under 1000 at `i`: [hundreds [e …]] | tens [e unit] | teen | unit | cem. */
function group(t: readonly string[], i: number): { value: number; next: number } | null {
  const w = t[i];
  if (w === undefined) return null;
  if (w === "cem") return { value: 100, next: i + 1 };
  if (w in HUNDREDS) {
    let value = HUNDREDS[w]!;
    let next = i + 1;
    if (t[next] === "e") {
      const rest = belowHundred(t, next + 1);
      if (rest !== null) {
        value += rest.value;
        next = rest.next;
      }
    }
    return { value, next };
  }
  return belowHundred(t, i);
}

function belowHundred(t: readonly string[], i: number): { value: number; next: number } | null {
  const w = t[i];
  if (w === undefined) return null;
  if (w in TENS) {
    const value = TENS[w]!;
    if (t[i + 1] === "e" && t[i + 2] !== undefined && t[i + 2]! in UNITS && UNITS[t[i + 2]!]! > 0) {
      return { value: value + UNITS[t[i + 2]!]!, next: i + 3 };
    }
    return { value, next: i + 1 };
  }
  if (w in TEENS) return { value: TEENS[w]!, next: i + 1 };
  if (w in UNITS) return { value: UNITS[w]!, next: i + 1 };
  return null;
}

/** A whole cardinal at `i` (with "mil"), or null. */
function cardinal(t: readonly string[], i: number): { value: number; next: number } | null {
  let first = group(t, i);
  let total = 0;
  let next = i;
  if (t[i] === "mil") {
    total = 1000;
    next = i + 1;
    first = null;
  } else if (first !== null && t[first.next] === "mil") {
    total = first.value * 1000;
    next = first.next + 1;
    first = null;
  } else if (first !== null) {
    return first;
  } else {
    return null;
  }
  // After "mil": "e" + group, or a group directly ("dois mil quatrocentos e cinquenta").
  const after = t[next] === "e" ? group(t, next + 1) : group(t, next);
  if (after !== null) return { value: total + after.value, next: after.next };
  return { value: total, next };
}

/** pt-PT text → normalised tokens with every number as digits (see the module comment). */
export function numberTokens(text: string, options: NumberOptions = {}): string[] {
  const prepared = text
    .replace(/€/g, " eur ")
    .replace(/(\d)\.(\d{3})(?!\d)/g, "$1$2") // 2.450 → 2450
    .replace(/meio-dia/gi, " meio dia ")
    .replace(/meia-noite/gi, " meia noite ");
  const raw: string[] = [];
  for (const word of normaliseTurn(prepared).split(" ").filter(Boolean)) {
    for (const part of word.match(/\d+|\p{L}+/gu) ?? []) raw.push(part);
  }

  const out: string[] = [];
  for (let i = 0; i < raw.length;) {
    const w = raw[i]!;
    // «meio dia» / «meia noite»
    if (w === "meio" && raw[i + 1] === "dia") {
      out.push("12");
      i += 2;
      continue;
    }
    if (w === "meia" && raw[i + 1] === "noite") {
      out.push("0");
      i += 2;
      continue;
    }
    // «primeiro de» (the first day of a month)
    if (w === "primeiro" && raw[i + 1] === "de") {
      out.push("1");
      i += 1;
      continue;
    }
    // «um quarto para as onze» → 10 45
    if (
      (w === "um" || w === "1") &&
      raw[i + 1] === "quarto" &&
      raw[i + 2] === "para" &&
      (raw[i + 3] === "as" || raw[i + 3] === "a")
    ) {
      const hour = upTo(raw[i + 4], 24)
        ? { value: Number(raw[i + 4]), next: i + 5 }
        : cardinal(raw, i + 4);
      if (hour !== null) {
        out.push(String((hour.value + 23) % 24), "45");
        i = hour.next;
        continue;
      }
    }
    const n = isDigits(w) ? { value: digitToken(w), next: i + 1 } : cardinal(raw, i);
    if (n !== null) {
      out.push(String(n.value));
      i = n.next;
      // «… e meia» / «… e (um) quarto» after an hour
      if (raw[i] === "e" && raw[i + 1] === "meia" && raw[i + 2] !== "noite") {
        out.push("30");
        i += 2;
      } else if (raw[i] === "e" && raw[i + 1] === "quarto") {
        out.push("15");
        i += 2;
      } else if (raw[i] === "e" && raw[i + 1] === "um" && raw[i + 2] === "quarto") {
        out.push("15");
        i += 3;
      }
      continue;
    }
    out.push(UNIT[w] ?? (EURO.has(w) ? "eur" : w));
    i += 1;
  }
  if (options.keepUnits === true) return out;
  // Units dropped only inside a clock expression: <0-23> hora [e] <0-59> [min].
  const clock: string[] = [];
  for (let k = 0; k < out.length;) {
    if (upTo(out[k], 23) && out[k + 1] === "hora") {
      clock.push(out[k]!);
      k += 2;
      const m = out[k] === "e" && upTo(out[k + 1], 59) ? k + 1 : upTo(out[k], 59) ? k : -1;
      if (m !== -1) {
        clock.push(out[m]!);
        k = m + 1;
        if (out[k] === "min") k += 1;
      }
      continue;
    }
    clock.push(out[k]!);
    k += 1;
  }
  // An "e" between two numbers joins nothing ("10 e 30" → 10 30).
  return clock.filter((w, k) => !(w === "e" && isDigits(clock[k - 1]) && isDigits(clock[k + 1])));
}

/** The numbers of a text, as digit strings, in order. */
export function numbersIn(text: string): string[] {
  return numberTokens(text).filter(isDigits);
}
