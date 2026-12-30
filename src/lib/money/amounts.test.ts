import { describe, expect, it } from "vitest";

import { amountsIn, namesShownAmount } from "./amounts";

describe("amountsIn", () => {
  it.each([
    ["24.106,89 €", 2_410_689],
    ["€24,106.89", 2_410_689],
    ["24 106,89", 2_410_689],
    ["24106.89", 2_410_689],
    ["24\u00a0106,89\u00a0€", 2_410_689],
    ["1.200", 120_000],
    ["1,200 euros", 120_000],
    ["1200EUR", 120_000],
    ["12 mil", 1_200_000],
    ["48k", 4_800_000],
    ["30 €", 3_000],
    ["$7.5", 750],
    ["valor:24106,89", 2_410_689],
    ["24.106,89/ano", 2_410_689],
    ["valor-24106.89", 2_410_689],
    ["(24106.89)", 2_410_689],
    ["x24106.89", 2_410_689],
    ["valor=1200", 120_000],
    ["https://example.com/1200/x", 120_000],
    ["75,50", 7_550],
    ["80,00", 8_000],
    ["80 PLN", 8_000],
    ["80 dollars", 8_000],
    ["1,2 milhões", 120_000_000],
    ["1.2M€", 120_000_000],
    ["1.2 million", 120_000_000],
    ["5000x2", 500_000],
    ["2x5000", 500_000],
    ["5000kr", 500_000],
    ["24&nbsp;106,89", 2_410_689],
  ])("reads %s", (text, cents) => {
    expect([...amountsIn(`falta receber ${text}.`)]).toContain(cents);
  });

  it.each([
    "às 10:30",
    "2026-12-27",
    "27/12/2026",
    "task 30",
    "27.12.2026",
    "2026-12-27T10:30:00.250Z",
    "v1.2.3",
    "a1200b",
    "10000000-0000-4000-8000-000000000003",
  ])("does not take %s for an amount", (text) => {
    expect([...amountsIn(text)]).toEqual([]);
  });
});

it.each([
  ["dia 27 300 €", [2_730_000, 30_000]],
  ["300 500 €", [30_050_000, 30_000, 50_000]],
  ["24 106 300", [2_410_600, 10_630_000]],
])("reads the figures in %s every way they can be meant", (text, cents) => {
  expect([...amountsIn(text)]).toEqual(expect.arrayContaining(cents));
});

it.each([
  ["groups", "1".concat(" 123".repeat(16_000))],
  ["dots", "1".concat(".123".repeat(16_000), "4")],
  ["mixed", "1 123.123 ".repeat(6_500)],
  ["digits", "9".repeat(64_000)],
  ["ids", "0a1b2c3d-".repeat(7_000)],
])("takes little time over 64 KB of %s", (_name, text) => {
  const startedAt = performance.now();
  amountsIn(text);
  expect(performance.now() - startedAt).toBeLessThan(500);
});

describe("namesShownAmount", () => {
  const shown = [24106.89, 300, 45];

  it.each([
    [{ title: "Cobrar 24.106,89 €" }],
    [{ title: "Cobrar", payload: { note_md: "linha\n24106.89" } }],
    [{ tags: ["ok", "são 24 107 euros"] }],
    [{ body_md: "alojamento: 300" }],
    [{ body_md: "faltam 45 €" }],
    [{ metadata: { total: 24106.89 } }],
    [{ metadata: { limit: 300 } }],
    [{ limit: 24106.89 }],
    [{ metadata: { "24.106,89": true } }],
  ])("finds it in %j", (body) => {
    expect(namesShownAmount(body, shown)).toBe(true);
  });

  it.each([
    [{ title: "Cobrar a segunda metade", deadline_at: "2026-12-27T10:30:00Z" }],
    [{ title: "45 minutos de reunião" }],
    [{ title: "Orçamento de 9 000 €" }],
    [{ sort_order: 300, duration_min: 300 }],
    [{ project: "00000300-0000-4000-8000-000000000300" }],
    [null],
  ])("lets %j through", (body) => {
    expect(namesShownAmount(body, shown)).toBe(false);
  });

  it("asks nothing when nothing was shown", () => {
    expect(namesShownAmount({ title: "24.106,89 €" }, [])).toBe(false);
  });
});

describe("without references", () => {
  it.each([
    ["Retainer 2026", []],
    ["FT 2026/123", []],
    ["fatura n.º 1200", []],
    ["pedido #1200", []],
    ["acordado 35000", [3_500_000]],
    ["35000/ano", [3_500_000]],
    ["acordado 2000", [200_000]],
    ["2026 €", [202_600]],
    ["FT 88: 1.250,50", [125_050]],
    ["orçamento 450", [45_000]],
  ])("reads %s as %j", (text, cents) => {
    expect([...amountsIn(text, { references: false })]).toEqual(cents);
  });
});

describe("a rounded amount", () => {
  it.each(["24,1 mil", "24k", "24 mil", "24,11 mil"])("%s is 24 106,89", (text) => {
    expect(namesShownAmount({ text }, [24_106.89])).toBe(true);
  });
  it.each(["1,2 milhões", "1.23M", "1 milhão"])("%s is 1 234 567", (text) => {
    expect(namesShownAmount({ text }, [1_234_567])).toBe(true);
  });
  it.each(["25 mil", "24,3 mil", "1 mil"])("%s is not", (text) => {
    expect(namesShownAmount({ text }, [24_106.89])).toBe(false);
  });
  it("does not make an amount out of a much smaller or larger one", () => {
    expect(namesShownAmount({ text: "1 mil visitas" }, [600, 5_200_000])).toBe(false);
  });
});
