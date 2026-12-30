import { describe, expect, it } from "vitest";

import { formatAmount, parseAmount, sumOf } from "./totals";

const line = (kind: string, status: string, amount: number) => ({ kind, status, amount });

describe("sumOf", () => {
  it("adds one kind by state, in cents", () => {
    const lines = [
      line("income", "paid", 0.1),
      line("income", "paid", 0.2),
      line("income", "planned", 1000),
      line("cost", "paid", 999),
      line("income", "invoiced", -50.25),
    ];
    expect(sumOf(lines, "income")).toEqual({
      planned: 1000,
      invoiced: -50.25,
      paid: 0.3,
      total: 950.05,
    });
    expect(sumOf([], "cost")).toEqual({ planned: 0, invoiced: 0, paid: 0, total: 0 });
  });
});

describe("parseAmount", () => {
  it.each([
    ["1200", 1200],
    ["1 234,50", 1234.5],
    ["1.234,50 €", 1234.5],
    ["1,234.50", 1234.5],
    ["12,5", 12.5],
    ["12.5", 12.5],
    ["-300", -300],
    ["1.234.567", 1234567],
    ["1.234", 1234],
  ])("reads %s in Portuguese", (text, amount) => {
    expect(parseAmount(text, ",")).toBe(amount);
  });

  it("groups by the other mark in English", () => {
    expect(parseAmount("1,234", ".")).toBe(1234);
    expect(parseAmount("1.23", ".")).toBe(1.23);
  });

  // One mark, three digits after it, and it is the language's decimal mark: neither reading is safe.
  it.each([
    ["1,234", ","],
    ["1.234", "."],
    ["", ","],
    ["abc", ","],
    ["12 euros", ","],
    ["1,23456", ","],
    ["99999999999999", ","],
    ["--5", ","],
  ] as const)("does not guess at %s", (text, decimal) => {
    expect(parseAmount(text, decimal)).toBeNull();
  });
});

it("writes an amount in any currency, and never a negative zero", () => {
  expect(formatAmount(1234.5, "EUR").replace(/\s/g, " ")).toBe("1234,50 €");
  expect(formatAmount(-0.000001, "EUR").replace(/\s/g, " ")).toBe("0,00 €");
  expect(formatAmount(10, "CHF")).toContain("CHF");
  expect(formatAmount(10, "??")).toBe("10.00 ??");
});
