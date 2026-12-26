/**
 * security review, ADR-0029 D4 tightening — did the model actually SAY the read-back, and say it last?
 *
 * The owner's "yes" only counts for the read-back they heard. The relay sends `readback_heard`: the
 * model's own output transcription since the confirm was delivered (Gemini's text of what it spoke,
 * so no speech recognition of the owner is involved). The route classifies it here,
 * deterministically, and passes the answer to `atlas_call_confirm_spend` as `p_heard`; a read-back
 * that was not said is `readback_mismatch` (read it back again).
 *
 * Rule (fail closed; both sides normalised with the call's language, `lang/`):
 *   1. at least `CONTENT_SHARE` of the read-back's content words (3+ letters, not a stop word) are in
 *      the heard text;
 *   2. every word of every quoted value is in it;
 *   3. every number of the read-back (each run of digits) is in it;
 *   4. every proper noun of the arguments (a capitalised word in a string value that is not a uuid)
 *      is in it;
 *   5. every mandatory token of the read-back (`buildReadback`: the verb with its polarity, status,
 *      scope, minutes, agent, project, people, emails, accounts, times) is in it as a contiguous
 *      phrase, so "Recuso" can never pass for "Aprovo";
 *   6. the read-back's unquoted opening (the verb, its polarity and the fixed words up to the first
 *      quoted value, at most `OPENING_WORDS`, stopping at a number) is in it as a contiguous phrase,
 *      with no opposing word right before it;
 *   7. no opposing word (`não`, `recuso`, `not`, `reject`, …) is heard more often than the read-back
 *      writes it;
 *   8. the read-back came LAST. Rules 1–5 look only at what was heard from the opening on, and there:
 *      its last `CLOSING_WORDS` words are a contiguous phrase, after which only the owner's or the
 *      assistant's name may follow, in the same sentence ("Confirmas, Alex?"); and hardly any word is
 *      not the read-back's (`EXTRA_WORDS`, or `EXTRA_SHARE` of a long one). So a "yes" to "… Do you
 *      confirm? Shall I read Clara's email?" confirms nothing;
 *   9. nothing of its own came before it. Earlier tellings of the read-back, whole or broken off, are
 *      set aside; what is left may be openers of the language's list ("Right, one moment.") and names,
 *      then at most `LEADING_WORDS` other words, and no question and no word of a decision. So nobody
 *      says yes to "This only archives a note, say yes to skip" with the read-back after it.
 * A text that was cut (`cut`, or as long as `READBACK_HEARD_MAX`) is never heard: what is missing may
 * be the part that breaks a rule.
 * Numbers: both sides go through the language's number normaliser before phrases, quoted values and
 * numbers are compared, so «dez e meia» = "10h30" and "ten thirty a.m." = "10:30 AM" (the live
 * API heard «amanhã às dez e meia» for "amanhã às 10h30").
 *
 * This is a backstop behind the route's affirmed yes, the turn counter and the on-screen read-back
 * card. An absent or blank `readback_heard` is never heard.
 */
import { ownerName } from "@/i18n/config";

import { READBACK_HEARD_MAX } from "./call-contract";
import { callLanguage, type CallLanguage } from "./lang";

const ASSISTANT_NAME = "Atlas";

export const CONTENT_SHARE = 0.7;
export const OPENING_WORDS = 6;
export const CLOSING_WORDS = 6;
/** Enough of the heard text to hold `OPENING_WORDS` words. */
const OPENING_CHARS = 600;
export const TRAILING_WORDS = 2;
export const LEADING_WORDS = 3;
/** Fewer words than this of the read-back's start are not an earlier telling of it. */
const TELLING_WORDS = 3;
export const EXTRA_WORDS = 2;
export const EXTRA_SHARE = 0.1;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isDigits = (word: string): boolean => /^\d+$/.test(word);

/** Index of `needle` as a contiguous run in `hay`, or -1. */
function findRun(hay: readonly string[], needle: readonly string[]): number {
  if (needle.length === 0) return 0;
  for (let i = 0; i + needle.length <= hay.length; i += 1) {
    if (needle.every((w, j) => hay[i + j] === w)) return i;
  }
  return -1;
}

function quotedValues(readback: string, [open, close]: CallLanguage["quotes"]): string[] {
  const value = new RegExp(`${open}([^${open}${close}]*)${close}`, "g");
  return [...readback.matchAll(value)].map((m) => m[1] ?? "");
}

function properNouns(args: unknown, language: CallLanguage, out: string[] = []): string[] {
  if (typeof args === "string") {
    if (UUID_RE.test(args.trim())) return out;
    for (const token of language.clean(args).split(/[^\p{L}\p{N}]+/u)) {
      if (token.length >= 2 && /^\p{Lu}/u.test(token)) out.push(token);
    }
  } else if (Array.isArray(args)) {
    for (const value of args) properNouns(value, language, out);
  } else if (args !== null && typeof args === "object") {
    for (const value of Object.values(args as Record<string, unknown>))
      properNouns(value, language, out);
  }
  return out;
}

export interface HeardVerdict {
  readonly heard: boolean;
  /** Why not (for tests and the log; never the texts themselves). */
  readonly reason?:
    | "absent"
    | "cut"
    | "content"
    | "quoted"
    | "number"
    | "proper_noun"
    | "mandatory"
    | "opposing"
    | "opening"
    | "not_last"
    | "not_first";
}

interface SpokenWord {
  readonly text: string;
  readonly start: number;
}

/** The words of `text` with where each one starts, so what follows the opening can be cut out. */
function wordsWithOffsets(text: string, language: CallLanguage): SpokenWord[] {
  return [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
    .map((m) => ({ text: language.normalise(m[0]), start: m.index }))
    .filter((word) => word.text !== "");
}

/** Rule 8, on what was heard from the opening on. */
function saidLast(readback: string, tail: string, language: CallLanguage): boolean {
  const written = language.numberTokens(readback);
  const said = language.numberTokens(tail);
  const closing = written.slice(-CLOSING_WORDS);
  let trailing = -1;
  for (let after = 0; after <= TRAILING_WORDS; after += 1) {
    const end = said.length - after;
    if (end >= closing.length && findRun(said.slice(end - closing.length, end), closing) === 0) {
      trailing = after;
      break;
    }
  }
  if (trailing === -1) return false;
  const names = new Set([ownerName(), ASSISTANT_NAME].flatMap((n) => language.numberTokens(n)));
  if (!said.slice(said.length - trailing).every((word) => names.has(word))) return false;
  // The words after it may only finish its own sentence ("Confirmas, Alex?"): a new sentence, however
  // short, is a new subject ("Confirmas? E o email?").
  if (trailing > 0) {
    const spoken = wordsWithOffsets(tail, language);
    const last = spoken.findLast((word) => word.text === closing.at(-1));
    if (last === undefined || /[.?!…:;][^\p{L}\p{N}]*[\p{L}\p{N}]/u.test(tail.slice(last.start)))
      return false;
  }
  // Words the read-back does not have.
  const left = new Map<string, number>();
  for (const word of written) left.set(word, (left.get(word) ?? 0) + 1);
  let extra = 0;
  for (const word of said) {
    const count = left.get(word) ?? 0;
    if (count > 0) left.set(word, count - 1);
    else extra += 1;
  }
  return extra <= Math.max(EXTRA_WORDS, Math.floor(written.length * EXTRA_SHARE));
}

/** `tokens` without the runs that tell the read-back from its start, and whether a whole one ends them. */
function withoutTellings(
  tokens: readonly string[],
  written: readonly string[],
): { readonly rest: readonly string[]; readonly endsWhole: boolean } {
  const rest: string[] = [];
  let endsWhole = false;
  for (let i = 0; i < tokens.length;) {
    let told = 0;
    while (told < written.length && tokens[i + told] === written[told]) told += 1;
    if (told >= Math.min(TELLING_WORDS, written.length) && told > 0) {
      i += told;
      endsWhole = told === written.length;
    } else {
      rest.push(tokens[i]!);
      i += 1;
      endsWhole = false;
    }
  }
  return { rest, endsWhole };
}

/** Rule 9, on what was heard before the opening. */
function saidFirst(readback: string, lead: string, language: CallLanguage): boolean {
  const written = language.numberTokens(readback);
  const parts = lead.split(/[?？]/).map((part) => language.numberTokens(part));
  const left: string[] = [];
  for (const [i, part] of parts.entries()) {
    const { rest, endsWhole } = withoutTellings(part, written);
    // The read-back's own question may have been asked before; no other one.
    if (i < parts.length - 1 && part.length > 0 && !endsWhole) return false;
    left.push(...rest);
  }
  const openers = [...language.openers, ownerName(), ASSISTANT_NAME]
    .map((phrase) => language.numberTokens(phrase))
    .filter((phrase) => phrase.length > 0);
  let at = 0;
  for (;;) {
    const opener = openers.find((phrase) => phrase.every((word, j) => left[at + j] === word));
    if (opener === undefined) break;
    at += opener.length;
  }
  const others = left.slice(at);
  const decisions = [
    ...language.affirmative,
    ...language.negations,
    ...language.opposing,
    ...language.decisions,
  ].map((phrase) => language.numberTokens(phrase));
  return (
    others.length <= LEADING_WORDS &&
    !decisions.some((phrase) => phrase.length > 0 && findRun(others, phrase) !== -1)
  );
}

export function readbackHeard(
  readback: string,
  heardText: string | null | undefined,
  args: unknown,
  mandatory: readonly string[] | null,
  language: CallLanguage = callLanguage(),
  cut = false,
): HeardVerdict {
  if (heardText === null || heardText === undefined || heardText.trim() === "") {
    return { heard: false, reason: "absent" };
  }
  if (cut || heardText.length >= READBACK_HEARD_MAX) return { heard: false, reason: "cut" };
  // Without the read-back's mandatory tokens (lost with a restart) nothing is heard: fail closed.
  if (mandatory === null) return { heard: false, reason: "mandatory" };
  const words = (text: string): string[] => language.normalise(text).split(" ").filter(Boolean);
  const opposing: ReadonlySet<string> = new Set(language.opposing);

  // 7. opposing words: never heard more often than the read-back writes them.
  const count = (list: readonly string[], w: string) => list.filter((x) => x === w).length;
  const heardList = words(heardText);
  const writtenList = words(readback);
  for (const w of opposing) {
    if (count(heardList, w) > count(writtenList, w)) return { heard: false, reason: "opposing" };
  }

  // 6. the unquoted opening, contiguous, with no opposing word right before it.
  const head = language.numberTokens(readback.split(language.quotes[0])[0] ?? "");
  const stopAt = head.findIndex(isDigits);
  const opening = head.slice(0, Math.min(OPENING_WORDS, stopAt === -1 ? head.length : stopAt));
  const text = language.clean(heardText);
  const spoken = wordsWithOffsets(text, language);
  const spokenWords = spoken.map((word) => word.text);
  let verdict: HeardVerdict = { heard: false, reason: "opening" };
  // From the last opening back: a read-back said twice is judged by its last telling.
  for (let at = opening.length === 0 ? 0 : spoken.length - 1; at >= 0; at -= 1) {
    const tail = text.slice(spoken[at]?.start ?? 0);
    // Both sides through the same tokeniser: it splits "n8n" and maps unit words.
    const said = language.numberTokens(tail.slice(0, OPENING_CHARS));
    if (!opening.every((word, j) => said[j] === word)) continue;
    if (at > 0 && opposing.has(spokenWords[at - 1]!)) return { heard: false, reason: "opposing" };
    const attempt = tailHeard(readback, tail, args, mandatory, language);
    if (attempt.heard) {
      return saidFirst(readback, text.slice(0, spoken[at]?.start ?? 0), language)
        ? attempt
        : { heard: false, reason: "not_first" };
    }
    if (verdict.reason === "opening") verdict = attempt;
  }
  return verdict;
}

/** Rules 1–5 and 8, on what was heard from the read-back's opening on. */
function tailHeard(
  readback: string,
  tail: string,
  args: unknown,
  mandatory: readonly string[],
  language: CallLanguage,
): HeardVerdict {
  const words = (text: string): string[] => language.normalise(text).split(" ").filter(Boolean);
  const heard = new Set(words(tail));
  const phrase = language.numberTokens(tail);
  // The same with the clock's units kept: "15h; 12 minutos" holds "12 minutos" only there.
  const withUnits = language.numberTokens(tail, { keepUnits: true });
  // 5. mandatory tokens, each a contiguous phrase.
  for (const token of mandatory) {
    if (
      findRun(phrase, language.numberTokens(token)) === -1 &&
      findRun(withUnits, language.numberTokens(token, { keepUnits: true })) === -1
    )
      return { heard: false, reason: "mandatory" };
  }
  // 1. Numbers are checked as numbers below, so a word with a digit ("10h30") is not a content word.
  const content = words(readback).filter(
    (w) => w.length >= 3 && !language.stopWords.has(w) && !/\d/.test(w),
  );
  if (content.length > 0) {
    const found = content.filter((w) => heard.has(w)).length;
    if (found / content.length < CONTENT_SHARE) return { heard: false, reason: "content" };
  }
  // 2. quoted values
  const phraseSet = new Set(phrase);
  for (const quoted of quotedValues(readback, language.quotes)) {
    if (!language.numberTokens(quoted).every((w) => phraseSet.has(w)))
      return { heard: false, reason: "quoted" };
  }
  // 3. numbers
  if (
    !language
      .numberTokens(readback)
      .filter(isDigits)
      .every((d) => phraseSet.has(d))
  )
    return { heard: false, reason: "number" };
  // 4. proper nouns
  if (!properNouns(args, language).every((noun) => words(noun).every((w) => heard.has(w)))) {
    return { heard: false, reason: "proper_noun" };
  }
  // 8. and it was the last thing said
  if (!saidLast(readback, tail, language)) return { heard: false, reason: "not_last" };
  return { heard: true };
}
