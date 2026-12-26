// @vitest-environment node
import { describe, expect, it } from "vitest";

import { numberTokens } from "./numbers-en";

const same = (a: string, b: string): void => expect(numberTokens(a), a).toEqual(numberTokens(b));
const differ = (a: string, b: string): void =>
  expect(numberTokens(a), `${a} / ${b}`).not.toEqual(numberTokens(b));
const digits = (text: string): string[] => numberTokens(text).filter((w) => /^\d+$/.test(w));

describe("numberTokens, English", () => {
  it("cardinals in words become digits", () => {
    expect(digits("two hundred and fifty")).toEqual(["250"]);
    expect(digits("two hundred fifty")).toEqual(["250"]);
    expect(digits("a hundred")).toEqual(["100"]);
    expect(digits("one hundred and one")).toEqual(["101"]);
    expect(digits("a thousand")).toEqual(["1000"]);
    expect(digits("two thousand four hundred and fifty")).toEqual(["2450"]);
    expect(digits("twenty-four hundred and fifty")).toEqual(["2450"]);
    expect(digits("two million three hundred thousand")).toEqual(["2300000"]);
    expect(digits("2 thousand")).toEqual(["2000"]);
    expect(digits("nineteen, twenty-one, thirty")).toEqual(["19", "21", "30"]);
    expect(digits("zero")).toEqual(["0"]);
  });

  it("clock times: digits, words, half past, quarter past and to, noon and midnight", () => {
    same("tomorrow at 10:30 AM", "tomorrow at ten thirty a.m.");
    same("at 10:30 AM", "at half past ten AM");
    same("at 10:30 AM", "at ten thirty in the morning");
    same("at 10:15 PM", "at a quarter past ten PM");
    same("at 10:15 PM", "at quarter after ten p.m.");
    same("at 10:45 AM", "at a quarter to eleven AM");
    same("at 12:45 PM", "at quarter to one PM");
    same("at 9 AM", "at nine o'clock AM");
    same("at 9 AM", "at 9:00 AM");
    same("at 9:05 AM", "at nine oh five AM");
    same("at 12 PM", "at noon");
    same("at 12 PM", "at 12 noon");
    same("at 12 AM", "at midnight");
    same("at 3 PM", "at three in the afternoon");
    same("at 8 PM", "at eight in the evening");
  });

  it("morning and evening are never the same time", () => {
    differ("at 9 AM", "at 9 PM");
    differ("at 9 AM", "at nine");
    differ("at 12 PM", "at midnight");
    differ("at 10:30 AM", "at 10:30 PM");
    differ("at 10:30 AM", "at 11:30 AM");
  });

  it("dates: ordinals and years", () => {
    same("Friday, December 11, 2026", "Friday, December eleventh, twenty twenty-six");
    same("December 11, 2026", "December 11th, two thousand twenty-six");
    same("December 11, 2026", "December eleventh two thousand and twenty-six");
    same("January 1", "January first");
    same("March 31", "March thirty-first");
    same("May 22", "May twenty-second");
    same("nineteen ninety-nine", "1999");
    differ("December 11, 2026", "December eleventh, twenty twenty-seven");
    differ("December 11", "December twelfth");
  });

  it("amounts: the sign, the comma and the words", () => {
    same("€2,450", "two thousand four hundred and fifty euros");
    same("2,450 €", "€2450");
    same("$1,234,567", "1234567 dollars");
    same("10%", "ten percent");
    same("1.5 million", "one point five million");
    differ("€2,450", "$2,450");
  });

  it("units always stay: 30 minutes is never 30 hours", () => {
    same("30 minutes", "thirty minutes");
    differ("30 minutes", "30 hours");
    differ("30 minutes", "30");
  });

  it("an email address is spelled out", () => {
    same("email ines@site.example", "email ines at site dot example");
    same("a_b@my-site.example", "a underscore b at my dash site dot example");
    differ("ines@site.example", "ines@site.test");
  });

  it("digit strings stay strings", () => {
    expect(digits("call 0912345678")).toEqual(["0912345678"]);
    expect(digits("id 12345678901234567")).toEqual(["12345678901234567"]);
    expect(digits("910 000 002")).toEqual(["910", "000", "002"]);
  });

  it("numbers next to each other stay apart", () => {
    expect(digits("ten thirty")).toEqual(["10", "30"]);
    expect(digits("two and three")).toEqual(["2", "3"]);
    expect(digits("from nine to ten")).toEqual(["9", "10"]);
    expect(digits("builder-1")).toEqual(["1"]);
    same("builder-1", "builder one");
  });

  it("contractions are one word", () => {
    expect(numberTokens("Don't, don’t")).toEqual(["dont", "dont"]);
  });
});
