/**
 * Amounts of money in text (ADR-0032 D5a).
 *
 * Atlas may be told a project's money when the person asking may see it. What it then writes into a
 * task, a comment or an ordinary note is read by people who may not. So the server compares the
 * figures in such a text with the ones it gave Atlas in the last day and refuses the text when one of
 * them is in it. A figure in words, a sum Atlas worked out itself or a paraphrase passes: this
 * catches a slip, not somebody determined (oss/SECURITY.md says so).
 *
 * A figure only counts when it equals one that was given, so reading too much into a text costs
 * little. What is taken out first are ids and dates, whose digits would match by chance.
 */

/** Below this, a bare number is more often a count or a day than an amount. */
const BARE_MINIMUM = 100;
/** numeric(14, 2): 999 999 999 999.99 */
const LARGEST_GROUPS = 4;

const IDS_AND_DATES =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b|\b\d{1,2}[/.-]\d{1,2}[/.-]\d{4}\b/gi;

const CURRENCY = String.raw`€|\$|£|zł|eur(?:os?)?|usd|gbp|chf|brl|pln|sek|nok|dkk|czk|huf|ron|cad|aud|jpy|cny|inr|mxn|aoa|mzn|cve|kr|d[oó]lar(?:es)?|dollars?|reais|libras?|pounds?|francos?|francs?|coroas?|kwanzas?|meticais`;
const SPACE = String.raw` \u00a0\u2009\u202f`;
/** Digits with any of the usual separators, and `k`/`mil` or `M`/`milhões` after them. */
const FIGURE = new RegExp(
  String.raw`(?<before>(?:${CURRENCY})[${SPACE}]?)?(?<!\d|\d[.,])(?<digits>\d{1,3}(?:[${SPACE}.,'’]\d{3})+(?!\d)(?:[.,]\d{1,2}(?!\d))?|\d+(?:[.,]\d{1,2}(?!\d))?)(?![.,]?\d)(?<scale>[${SPACE}]?(?:k|mil(?:h[oõ]es|h[aã]o)?|mio?|m|millions?|thousand)(?!\p{L}))?(?<after>[${SPACE}]?(?:${CURRENCY})(?!\p{L}))?`,
  "giu",
);
const LETTER = /\p{L}/u;
/** "5000x2", "2x5000": a multiplication, not a code. */
const TIMES_BEFORE = /\d[x×]$/iu;
const TIMES_AFTER = /^[x×]\d/iu;
const HTML_SPACES = /&(?:nbsp|thinsp|#0*160|#x0*a0);/gi;
const SPACES = new RegExp(`[${SPACE}]`);

/** "24.106,89", "24,106.89", "24 106.89", "24106,89" → 24106.89 */
function toNumber(digits: string): number {
  const compact = digits.replace(new RegExp(`[${SPACE}'’]`, "g"), "");
  const decimal = /[.,](\d{1,2})$/.exec(compact);
  const whole = decimal === null ? compact : compact.slice(0, decimal.index);
  return Number(`${whole.replace(/[.,]/g, "")}.${decimal?.[1] ?? "0"}`);
}

const cents = (value: number): number => Math.round(Math.abs(value) * 100);

/** A bare number that names a year or a document: "2026", "2026/123", "FT 88", "n.º 1200", "#1200". */
function isReference(digits: string, before: string, after: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  const value = Number(digits);
  return (
    (value >= 2015 && value <= 2040) ||
    /(?:\d\/|#|(?<!\p{L})(?:ft|fr|fs|nc|ref|no|nr|n)[.ºo°]*\s?)$/iu.test(before) ||
    /^\/\d/.test(after)
  );
}

/** What `k`, `mil`, `M` or `milhões` multiplies by. A small "m" is metres or minutes, except next to a currency. */
function scaleOf(word: string | undefined, marked: boolean): number {
  const unit = word?.trim() ?? "";
  if (/^(?:k|mil|thousand)$/i.test(unit)) return 1_000;
  return unit === "" || (unit === "m" && !marked) ? 1 : 1_000_000;
}

/** "24,1 mil" stands for anything that rounds to it, so it is kept with the size of its last digit. */
export interface RoundedAmount {
  readonly value: number;
  readonly step: number;
}

/**
 * Every amount a text may be naming, in cents. With `references: false`, a year or a document's number
 * is not one: for text that is only remembered, where "Retainer 2026" would make every later "2026"
 * suspect.
 */
export function amountsIn(
  source: string,
  { references = true, rounded }: { references?: boolean; rounded?: RoundedAmount[] } = {},
): Set<number> {
  const found = new Set<number>();
  const text = source.replace(HTML_SPACES, " ").replace(IDS_AND_DATES, " ");
  for (const match of text.matchAll(FIGURE)) {
    const { before, digits, scale, after } = match.groups ?? {};
    if (digits === undefined) continue;
    const currency = before !== undefined || after !== undefined;
    const times = scaleOf(scale, currency);
    // Two decimals are how money is written, also below the size at which a bare number counts.
    const marked = currency || /[.,]\d{2}$/.test(digits);
    const end = match.index + match[0].length;
    // Digits inside a word are part of a code ("a1200b"), unless they are written as an amount.
    const inWord =
      (before === undefined &&
        LETTER.test(text[match.index - 1] ?? "") &&
        !TIMES_BEFORE.test(text.slice(Math.max(0, match.index - 2), match.index))) ||
      (after === undefined &&
        times === 1 &&
        LETTER.test(text[end] ?? "") &&
        !TIMES_AFTER.test(text.slice(end, end + 2)));
    if (inWord && !marked && !/[.,]/.test(digits)) continue;

    if (!references && !marked && times === 1) {
      const before = text.slice(Math.max(0, match.index - 8), match.index);
      if (isReference(digits, before, text.slice(end, end + 2))) continue;
    }

    // Spaces group digits and also part numbers: "300 500 €" is 300 500, or 300 and 500. Every run of
    // neighbours is tried, up to the size of the largest amount the database holds.
    const parts = digits.split(SPACES);
    for (let from = 0; from < parts.length; from += 1) {
      for (let to = from + 1; to <= Math.min(from + LARGEST_GROUPS, parts.length); to += 1) {
        const written = parts.slice(from, to).join(" ");
        const value = toNumber(written) * times;
        if (value >= BARE_MINIMUM || marked) found.add(cents(value));
        if (times > 1) {
          const decimals = /[.,](\d{1,2})$/.exec(written)?.[1]?.length ?? 0;
          rounded?.push({ value: Math.round(value), step: times / 10 ** decimals });
        }
      }
    }
  }
  return found;
}

/** Whole numbers that are never money, by the name of their field, except in free `metadata`. */
const COUNTS = /^(?:duration_min|minutes|minutos|sort_order|limit|remind_.*|version)$/;

function* amountsInJson(
  value: unknown,
  rounded: RoundedAmount[],
  field = "",
  free = false,
): Generator<number> {
  if (typeof value === "string") yield* amountsIn(value, { rounded });
  else if (typeof value === "number") {
    const isCount = !free && Number.isInteger(value) && COUNTS.test(field);
    if (!isCount && Math.abs(value) >= BARE_MINIMUM) yield cents(value);
  } else if (Array.isArray(value))
    for (const item of value) yield* amountsInJson(item, rounded, field, free);
  else if (typeof value === "object" && value !== null) {
    for (const [name, item] of Object.entries(value)) {
      yield* amountsIn(name, { rounded });
      yield* amountsInJson(item, rounded, name, free || name === "metadata");
    }
  }
}

/** Is one of the `shown` amounts anywhere in this JSON body? A rounded one ("24 107", "24,1 mil") counts. */
export function namesShownAmount(body: unknown, shown: readonly number[]): boolean {
  if (shown.length === 0) return false;
  const wanted = new Set<number>();
  for (const amount of shown) {
    wanted.add(cents(amount));
    wanted.add(cents(Math.round(amount)));
    wanted.add(cents(Math.trunc(amount)));
  }
  wanted.delete(0);
  const rounded: RoundedAmount[] = [];
  for (const amount of amountsInJson(body, rounded)) if (wanted.has(amount)) return true;
  return rounded.some(({ value, step }) =>
    shown.some((amount) => {
      const size = Math.abs(amount) / step;
      // An amount of its own size: "5 mil" is no rounding of 5 200 000, nor "1 mil" of 600.
      return size >= 1 && (Math.round(size) * step === value || Math.trunc(size) * step === value);
    }),
  );
}
