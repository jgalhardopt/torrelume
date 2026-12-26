/**
 * ADR-0029 D4, docs/02 §11.2 — is the owner's turn after a read-back a clear "yes"?
 *
 * The `/api/atlas/call/tool` route decides this itself, deterministically, from the text of the
 * finished input transcription turn; the model that asked for the action never does. The answer is
 * passed to `atlas_call_confirm_spend` as `p_affirmed` (docs/01 §9.24), and nothing gated runs
 * unless it is `true`.
 *
 * Rule (fail closed), with the words of the call's language (`lang/`):
 *   1. normalise: accents off (and apostrophes in English), lower case, every run of characters that
 *      are not letters or digits becomes one space, trim;
 *   2. any negation word anywhere in the turn → not affirmed;
 *   3. otherwise affirmed only if the WHOLE turn is made of affirmative phrases (plus fillers such as
 *      "please", which confirm nothing alone): "sim, confirmo" and "yes, go ahead" are; "sim, mas às
 *      11", "acho que sim", "yes, but at 11" and "I think so" are not.
 * A yes in another language than the call's is not a yes.
 */
import { callLanguage, type CallLanguage } from "./lang";

export { normaliseTurn } from "./normalise";

interface Matcher {
  readonly negations: ReadonlySet<string>;
  readonly wholeTurn: RegExp;
}

const matchers = new Map<CallLanguage, Matcher>();

function matcherOf(language: CallLanguage): Matcher {
  let matcher = matchers.get(language);
  if (matcher === undefined) {
    const yes = language.affirmative.join("|");
    const fillers = language.affirmativeFillers.join("|");
    matcher = {
      negations: new Set(language.negations),
      wholeTurn:
        fillers === ""
          ? new RegExp(`^(?:${yes})(?: (?:${yes}))*$`)
          : new RegExp(`^(?:(?:${fillers}) )*(?:${yes})(?: (?:${yes}|${fillers}))*$`),
    };
    matchers.set(language, matcher);
  }
  return matcher;
}

/** True only for a clear "yes" (rule above). Null, empty or blank turns are never affirmed. */
export function isAffirmed(
  turn: string | null | undefined,
  language: CallLanguage = callLanguage(),
): boolean {
  if (turn === null || turn === undefined) return false;
  const normal = language.normalise(turn);
  if (normal === "") return false;
  const { negations, wholeTurn } = matcherOf(language);
  if (normal.split(" ").some((word) => negations.has(word))) return false;
  return wholeTurn.test(normal);
}
