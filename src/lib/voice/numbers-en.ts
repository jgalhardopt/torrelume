/**
 * English numbers in words → digits, for the read-back check (`heard.ts`), as `numbers-pt.ts` does
 * for Portuguese. The voice's own transcript writes what it SAID: "tomorrow at ten thirty a.m.",
 * "December eleventh, twenty twenty-six", "two thousand four hundred and fifty euros". The
 * read-back says "10:30 AM", "December 11, 2026", "€2,450". Both sides go through `numberTokens`
 * before matching, so the same quantity gives the same tokens. Pure, deterministic.
 *
 *   - cardinals up to the millions, with or without "and"; "a hundred" is 100, "twenty-four hundred"
 *     is 2400; "2 thousand" is 2000;
 *   - ordinals: "eleventh", "11th" → 11;
 *   - years: 1910–1999 and 2010–2099 are two tokens on both sides ("2026", "twenty twenty-six" and
 *     "two thousand twenty-six" → 20 26);
 *   - clock: `am` and `pm` stay as tokens, so 9 AM never passes for 9 PM. "a.m.", "in the morning"
 *     → am; "in the afternoon", "in the evening" → pm; noon → 12 pm, midnight → 12 am; "half past
 *     ten" → 10 30, "quarter past ten" → 10 15, "quarter to eleven" → 10 45; "nine oh five" → 9 5;
 *     "o'clock" and ":00" before am/pm are dropped ("9:00 AM" = "nine AM");
 *   - amounts: the currency goes after the number as a word ("€2,450" = "2450 euros"); a thousands
 *     comma is joined; "%" is "percent"; "point" between two numbers is dropped (1.5);
 *   - an email address is spelled out ("ines@site.example" = "ines at site dot example");
 *   - "minute(s)" and "hour(s)" become `min` and `hour` and always stay: 30 minutes is never 30 hours;
 *   - digit strings stay strings: a leading zero is dropped only from a 1–2 digit part.
 */
import { normaliseTurn } from "./normalise";

const UNITS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
};
const TEENS: Readonly<Record<string, number>> = {
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};
const TENS: Readonly<Record<string, number>> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};
const ORDINAL_UNITS: Readonly<Record<string, number>> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
};
const ORDINALS: Readonly<Record<string, number>> = {
  ...ORDINAL_UNITS,
  tenth: 10,
  eleventh: 11,
  twelfth: 12,
  thirteenth: 13,
  fourteenth: 14,
  fifteenth: 15,
  sixteenth: 16,
  seventeenth: 17,
  eighteenth: 18,
  nineteenth: 19,
  twentieth: 20,
  thirtieth: 30,
};
const SCALES: Readonly<Record<string, number>> = {
  hundred: 100,
  thousand: 1000,
  million: 1_000_000,
};
const WORDS: Readonly<Record<string, string>> = {
  hour: "hour",
  hours: "hour",
  hr: "hour",
  hrs: "hour",
  minute: "min",
  minutes: "min",
  min: "min",
  mins: "min",
  euro: "eur",
  euros: "eur",
  eur: "eur",
  dollar: "usd",
  dollars: "usd",
  usd: "usd",
  pound: "gbp",
  pounds: "gbp",
  gbp: "gbp",
};

const own = (table: Readonly<Record<string, number>>, w: string | undefined): number | null =>
  w !== undefined && Object.hasOwn(table, w) ? table[w]! : null;
const isDigits = (w: string | undefined): boolean => w !== undefined && /^\d+$/.test(w);
/** A digit string as a token: leading zeros off only for 1–2 digits; never through a float. */
const digitToken = (w: string): string => (w.length <= 2 ? String(Number(w)) : w);

/** Apostrophes off, so "don't" and "o'clock" are one word. */
export function cleanEnglish(text: string): string {
  return text.replace(/(\p{L})['’‘ʼ`´′](?=\p{L})/gu, "$1");
}

interface Parsed {
  readonly value: number;
  readonly next: number;
}

function belowHundred(t: readonly string[], i: number): Parsed | null {
  const tens = own(TENS, t[i]);
  if (tens !== null) {
    const unit = own(UNITS, t[i + 1]) ?? own(ORDINAL_UNITS, t[i + 1]);
    return unit === null ? { value: tens, next: i + 1 } : { value: tens + unit, next: i + 2 };
  }
  const small = own(TEENS, t[i]) ?? own(UNITS, t[i]) ?? own(ORDINALS, t[i]);
  return small === null ? null : { value: small, next: i + 1 };
}

/** What may follow a scale word: [and] a smaller number. */
function rest(t: readonly string[], i: number, parse: typeof belowHundred): Parsed | null {
  return t[i] === "and" ? parse(t, i + 1) : parse(t, i);
}

/** Up to 9999 as said in hundreds: "two hundred and fifty", "twenty-four hundred". */
function hundreds(t: readonly string[], i: number): Parsed | null {
  const head =
    t[i] === "a" && t[i + 1] === "hundred" ? { value: 1, next: i + 1 } : belowHundred(t, i);
  if (head === null || t[head.next] !== "hundred") return head;
  const tail = rest(t, head.next + 1, belowHundred);
  return {
    value: head.value * 100 + (tail?.value ?? 0),
    next: tail?.next ?? head.next + 1,
  };
}

function thousands(t: readonly string[], i: number): Parsed | null {
  const head = t[i] === "a" && t[i + 1] === "thousand" ? { value: 1, next: i + 1 } : hundreds(t, i);
  if (head === null || t[head.next] !== "thousand") return head;
  const tail = rest(t, head.next + 1, hundreds);
  return {
    value: head.value * 1000 + (tail?.value ?? 0),
    next: tail?.next ?? head.next + 1,
  };
}

/** A whole cardinal (or ordinal) in words at `i`, or null. */
function cardinal(t: readonly string[], i: number): Parsed | null {
  if (t[i] === "zero") return { value: 0, next: i + 1 };
  const head = t[i] === "a" && t[i + 1] === "million" ? { value: 1, next: i + 1 } : thousands(t, i);
  if (head === null || t[head.next] !== "million") return head;
  const tail = rest(t, head.next + 1, thousands);
  return {
    value: head.value * 1_000_000 + (tail?.value ?? 0),
    next: tail?.next ?? head.next + 1,
  };
}

/** A number at `i`, in digits ("2", "2 thousand") or words, as a digit string. */
function numberAt(
  t: readonly string[],
  i: number,
): { readonly text: string; readonly next: number } | null {
  const w = t[i];
  if (w === undefined) return null;
  if (isDigits(w)) {
    const scale = w.length <= 4 ? own(SCALES, t[i + 1]) : null;
    return scale === null
      ? { text: digitToken(w), next: i + 1 }
      : { text: String(Number(w) * scale), next: i + 2 };
  }
  const n = cardinal(t, i);
  return n === null ? null : { text: String(n.value), next: n.next };
}

const YEAR_RE = /^(19|20)([1-9]\d)$/;

/** English text → normalised tokens with every number as digits (see the module comment). */
export function numberTokens(text: string): string[] {
  const prepared = cleanEnglish(text)
    .replace(/([\p{L}\p{N}._%+-]+)@([\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+)/gu, (address) =>
      address
        .replace("@", " at ")
        .replace(/\./g, " dot ")
        .replace(/_/g, " underscore ")
        .replace(/-/g, " dash "),
    )
    .replace(/([€$£])\s*(\d(?:[\d,.]*\d)?)/g, "$2 $1")
    .replace(/€/g, " euros ")
    .replace(/\$/g, " dollars ")
    .replace(/£/g, " pounds ")
    .replace(/%|\bper cent\b/gi, " percent ")
    .replace(/\b([ap])\.\s?m\b\.?/gi, " $1m ")
    .replace(/(\d),(?=\d{3}(?!\d))/g, "$1")
    .replace(/(\d)(?:st|nd|rd|th)\b/gi, "$1");
  const raw: string[] = [];
  for (const word of normaliseTurn(prepared).split(" ").filter(Boolean)) {
    for (const part of word.match(/\d+|\p{L}+/gu) ?? []) raw.push(part);
  }

  const out: string[] = [];
  const afterNumber = (): boolean => isDigits(out.at(-1));
  const period = (value: "am" | "pm"): void => {
    if (out.at(-1) !== "am" && out.at(-1) !== "pm") out.push(value);
  };
  for (let i = 0; i < raw.length;) {
    const w = raw[i]!;
    if (w === "noon" || w === "midnight") {
      if (out.at(-1) !== "12") out.push("12");
      out.push(w === "noon" ? "pm" : "am");
      i += 1;
      continue;
    }
    // "half past ten", "(a) quarter past ten", "(a) quarter to eleven"
    const q = w === "a" && raw[i + 1] === "quarter" ? i + 1 : i;
    if (w === "half" || raw[q] === "quarter") {
      const link = raw[q + 1];
      const hour = numberAt(raw, q + 2);
      const h = hour === null ? NaN : Number(hour.text);
      if (hour !== null && h >= 0 && h <= 23) {
        if (link === "past" || (link === "after" && w !== "half")) {
          out.push(String(h), w === "half" ? "30" : "15");
          i = hour.next;
          continue;
        }
        if (link === "to" && w !== "half") {
          out.push(String(h === 1 ? 12 : (h + 23) % 24), "45");
          i = hour.next;
          continue;
        }
      }
    }
    if (afterNumber()) {
      // "nine oh five", "one point five", "nine o'clock"
      if ((w === "oh" || w === "o") && numberAt(raw, i + 1) !== null) {
        i += 1;
        continue;
      }
      if (w === "point" && numberAt(raw, i + 1) !== null) {
        i += 1;
        continue;
      }
      if (w === "oclock") {
        i += 1;
        continue;
      }
    }
    if (w === "in" && raw[i + 1] === "the" && (afterNumber() || /^[ap]m$/.test(out.at(-1) ?? ""))) {
      const part = raw[i + 2];
      if (part === "morning" || part === "afternoon" || part === "evening") {
        period(part === "morning" ? "am" : "pm");
        i += 3;
        continue;
      }
    }
    const n = numberAt(raw, i);
    if (n !== null) {
      const year = YEAR_RE.exec(n.text);
      if (year !== null) out.push(year[1]!, year[2]!);
      else out.push(n.text);
      i = n.next;
      continue;
    }
    out.push(Object.hasOwn(WORDS, w) ? WORDS[w]! : w);
    i += 1;
  }
  // "9:00 AM" → 9 am
  return out.filter(
    (w, k) =>
      !(
        w === "0" &&
        (out[k + 1] === "am" || out[k + 1] === "pm") &&
        isDigits(out[k - 1]) &&
        Number(out[k - 1]) >= 1 &&
        Number(out[k - 1]) <= 12
      ),
  );
}
