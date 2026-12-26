/**
 * What the voice call needs to know about a language, in one place per locale (`pt.ts`, `en.ts`).
 *
 * The sentences themselves go through `tr()`; this is the rest: the words that count as a yes, the
 * words that turn a read-back round, how numbers and times are said, and the word tables a
 * read-back is built from. The words a matcher looks for are written normalised: no accents, lower
 * case, no punctuation (and in English no apostrophes), as `normalise` returns them.
 */
import type { Locale } from "@/i18n/config";

export interface SpokenDate {
  readonly year: number;
  /** 1–12 */
  readonly month: number;
  readonly day: number;
  /** 0 = Sunday */
  readonly weekday: number;
}

export interface NumberOptions {
  /** Keep "hour" and "minute" tokens inside a clock time (they are dropped by default). */
  readonly keepUnits?: boolean;
}

export interface CallLanguage {
  readonly locale: Locale;
  /** Gemini's prebuilt voice and speech language. An unknown voice name closes the socket (1007). */
  readonly voice: { readonly name: string; readonly language: string };

  /** Raw text → text the matchers can split into words (English drops apostrophes: don't → dont). */
  clean(text: string): string;
  /** `clean`, then accents off, lower case, punctuation to single spaces. */
  normalise(text: string): string;

  /* ---- consent (affirm.ts) ---- */
  /** A yes: the whole turn must be made of these (and `affirmativeFillers`), with at least one. */
  readonly affirmative: readonly string[];
  /** May stand beside a yes; on their own they confirm nothing. */
  readonly affirmativeFillers: readonly string[];
  /** Any of these anywhere in the turn is a no. */
  readonly negations: readonly string[];

  /* ---- was the read-back said (heard.ts) ---- */
  readonly stopWords: ReadonlySet<string>;
  /** Words that turn a read-back into its opposite when the model adds them. */
  readonly opposing: readonly string[];
  /** What may be said before a read-back without saying anything ("right", "one moment"). */
  readonly openers: readonly string[];
  /** Words that ask for or announce a decision; none may come before a read-back. */
  readonly decisions: readonly string[];
  /** The verb that opens a read-back, with its polarity ("Do not allow"), as group 1. */
  readonly openingVerb: RegExp;
  /** The marks around a value said word for word. */
  readonly quotes: readonly [open: string, close: string];
  /** Words with every number as digits, so "half past ten" and "10:30" compare equal. */
  numberTokens(text: string, options?: NumberOptions): string[];

  /* ---- mail redaction (redact.ts) ---- */
  /** Words that never count towards a substantive turn ("go on", "and then"). */
  readonly backchannel: readonly string[];
  /** The stored mail marker, as people read it. The stored text itself never changes. */
  mailMarker(count: number, list: string | null): string;

  /* ---- times (time.ts) ---- */
  readonly today: string;
  readonly tomorrow: string;
  readonly yesterday: string;
  clock(hour: number, minute: number): string;
  /** "Friday, December 18", with the year when asked. */
  longDate(date: SpokenDate, withYear: boolean): string;
  at(day: string, clock: string): string;
  /** A date with no time (`YYYY-MM-DD`), on its own and as "on that day". */
  date(iso: string): string;
  onDate(iso: string): string;
  /** Time zones whose city this language names differently from the IANA id. */
  readonly cities: Readonly<Record<string, string>>;

  /* ---- words in a read-back (tools/readback.ts) ---- */
  readonly priority: Readonly<Record<string, string>>;
  readonly status: Readonly<Record<string, string>>;
  readonly noteCategory: Readonly<Record<string, string>>;
  readonly interactionKind: Readonly<Record<string, string>>;
  readonly direction: Readonly<Record<"in" | "out", string>>;
  callOutcome(outcome: string): string;
  /** "a and b" */
  list(items: readonly string[]): string;
}
