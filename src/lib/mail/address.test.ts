// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { isPlainAddress, PLAIN_ADDRESS } from "./address";

describe("isPlainAddress", () => {
  it.each([
    "ana@example.test",
    "o'neil+tag@sub.example.test",
    "José@Example.TEST",
    "a_b-c=d@example.test",
    "ana@exämple.test",
  ])("takes %s", (a) => expect(isPlainAddress(a)).toBe(true));

  it.each([
    ["a comment nodemailer would drop", "ana@example.test(evil.test)"],
    ["a comment in the local part", "ana(x)@example.test"],
    ["an unclosed comment", "ana(@example.test"],
    ["a stray bracket", "ana]@example.test"],
    ["a trailing dot", "ana@example.test."],
    ["a domain that cannot be encoded", "aé@example.xn--a"],
  ])("refuses %s, which the pattern lets through", (_, a) => {
    expect(PLAIN_ADDRESS.test(a)).toBe(true);
    expect(isPlainAddress(a)).toBe(false);
  });

  it.each([
    "",
    "ana",
    "a@example.test, b@example.test",
    "Ana <ana@example.test>",
    "a@b@example.test",
  ])("refuses %j", (a) => expect(isPlainAddress(a)).toBe(false));
});
