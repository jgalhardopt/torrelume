import { describe, expect, it } from "vitest";

import { isAffirmed } from "./affirm";
import { en } from "./lang/en";
import { pt } from "./lang/pt";

const affirmed = (turn: string | null | undefined): boolean => isAffirmed(turn, en);

/** The question every English read-back ends with (`tools/readback.ts`). */
const QUESTION = "Do you confirm?";

describe("isAffirmed, English", () => {
  it.each([
    "yes",
    "Yes.",
    "YES!",
    "Yeah.",
    "yep",
    "Yes, yes.",
    "Yes, I confirm.",
    "I confirm.",
    "Confirmed.",
    "Yes, confirm.",
    "Yes please.",
    "Yes, please, go ahead.",
    "Please go ahead.",
    "Go ahead.",
    "Do it.",
    "ok",
    "Okay!",
    "O.K.",
    "OK, go ahead",
    "Sure.",
    "Alright.",
    "All right, do it.",
    "That's right.",
    "That’s right.", // a curly apostrophe
    "That's correct, go ahead.",
  ])("affirms %j", (turn) => {
    expect(affirmed(turn)).toBe(true);
  });

  it.each([
    // a plain no
    "no",
    "No.",
    "Nope.",
    "nah",
    "Never.",
    "No, thanks.",
    "Don't.",
    "Don’t.",
    "Dont do it",
    "Do not.",
    "Don't do it.",
    "Do not do it",
    "Wait.",
    "Hold on.",
    "Stop!",
    "Cancel.",
    "Never mind.",
    "Not yet.",
    "Not now",
    "I don't confirm.",
    "I do not confirm.",
    "Negative.",
    "That's wrong.",
    // a yes that takes it back or changes it
    "Yes, no, wait.",
    "Yes... wait.",
    "yes no",
    "Yes, but at eleven.",
    "Yes but change the title",
    "Yes, cancel it.",
    "Yes, cancel that",
    "Ok, cancel.",
    "Ok, stop.",
    "OK, hold on",
    "Yes, don't do it.",
    "Yes, do not do it.",
    "Sure, but not today.",
    "Go ahead and cancel it.",
    "Yes, for tomorrow.",
    "Yes, at eleven.",
    "Yes, instead call Tomas",
    "Yes and no.",
    // not a clear yes
    "I think so.",
    "I guess yes",
    "Maybe.",
    "Probably yes",
    "I suppose",
    "Not sure.",
    "Are you sure?",
    "Yes to what?",
    "Yes, read Clara's email.",
    "Say yes",
    "yesterday",
    "Thanks.",
    "OK, thanks.", // often a goodbye
    "Uh-huh.",
    "Mhm.",
    "What?",
    "Hello?",
    // said while thinking, or asking for a correction
    "Right.",
    "Correct.",
    "Correct the title.",
    // the start of a sentence whose "not" has not arrived yet
    "I do",
    "Please do",
    "Of course",
    "Absolutely",
    "Definitely",
    "do",
    // homophones of "no" in a transcript
    "Know.",
    "Now.",
    // a filler alone
    "please",
    "Please, please.",
    // nothing said
    "",
    "   ",
    "...",
    "\u200b",
  ])("refuses %j", (turn) => {
    expect(affirmed(turn)).toBe(false);
  });

  it("refuses a missing turn", () => {
    expect(affirmed(null)).toBe(false);
    expect(affirmed(undefined)).toBe(false);
  });

  it("never takes Atlas's own question, or the end of it, for a yes (speaker picked up by the mic)", () => {
    const words = QUESTION.replace("?", "").split(" ");
    for (let from = 0; from < words.length; from += 1) {
      for (let to = from + 1; to <= words.length; to += 1) {
        const echo = words.slice(from, to).join(" ");
        expect(affirmed(echo), echo).toBe(false);
        expect(affirmed(`${echo}?`), echo).toBe(false);
      }
    }
    expect(affirmed("confirm confirm")).toBe(false);
    expect(affirmed("confirm please")).toBe(false);
  });

  it("a negation anywhere in the turn wins over every yes", () => {
    for (const no of en.negations) {
      for (const yes of en.affirmative) {
        for (const turn of [`${yes} ${no}`, `${no} ${yes}`, `${yes} ${no} ${yes}`]) {
          expect(affirmed(turn), turn).toBe(false);
        }
      }
    }
  });

  it("any word that is not a yes, before or after one, makes it not a yes", () => {
    for (const yes of en.affirmative) {
      for (const word of ["tomorrow", "email", "maybe", "if", "and", "the", "eleven", "sim"]) {
        expect(affirmed(`${yes} ${word}`), `${yes} ${word}`).toBe(false);
        expect(affirmed(`${word} ${yes}`), `${word} ${yes}`).toBe(false);
      }
    }
  });
});

describe("the two languages do not answer for each other", () => {
  it("a Portuguese yes confirms nothing in an English call, and the other way round", () => {
    for (const turn of ["sim", "confirmo", "pode", "avança", "está bem", "isso"])
      expect(isAffirmed(turn, en), turn).toBe(false);
    for (const turn of ["yes", "yeah", "go ahead", "do it", "sure", "confirmed"])
      expect(isAffirmed(turn, pt), turn).toBe(false);
  });

  it("the lists are written the way the matcher reads them", () => {
    for (const language of [en, pt]) {
      for (const phrase of [
        ...language.affirmative,
        ...language.affirmativeFillers,
        ...language.negations,
        ...language.opposing,
        ...language.backchannel,
        ...language.stopWords,
      ]) {
        expect(language.normalise(phrase), phrase).toBe(phrase);
      }
      const negations = new Set(language.negations);
      for (const phrase of language.affirmative) {
        expect(
          phrase.split(" ").some((word) => negations.has(word)),
          phrase,
        ).toBe(false);
      }
    }
  });
});
