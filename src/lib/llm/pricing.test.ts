import { describe, expect, it } from "vitest";

import { estimateCostUsd } from "./pricing";

describe("estimateCostUsd", () => {
  it("computes cost from per-million input/output prices for a known model", () => {
    const cost = estimateCostUsd(
      "gemini",
      { input: 1_000_000, output: 1_000_000 },
      "gemini-3.8-flash",
    );
    expect(cost).toBeCloseTo(1.5 + 7.5, 6);
  });

  it("defaults to the provider's default model when none is given", () => {
    const withModel = estimateCostUsd(
      "deepseek",
      { input: 500_000, output: 200_000 },
      "deepseek-flash",
    );
    const withoutModel = estimateCostUsd("deepseek", { input: 500_000, output: 200_000 });
    expect(withoutModel).toBe(withModel);
  });

  it("returns null for an unrecognised model instead of guessing", () => {
    expect(
      estimateCostUsd("gemini", { input: 1000, output: 1000 }, "gemini-not-a-real-model"),
    ).toBe(null);
  });

  it("returns null for a Qwen Token Plan model, which bills credits and not dollars", () => {
    expect(estimateCostUsd("qwen", { input: 1000, output: 1000 }, "qwen3.8-flash")).toBe(null);
  });

  it("prices the OpenRouter catalog rows too", () => {
    const cost = estimateCostUsd(
      "openrouter",
      { input: 1_000_000, output: 1_000_000 },
      "google/gemini-3.5-flash-lite",
    );
    expect(cost).toBeCloseTo(0.3 + 2.5, 6);
  });

  it("scales linearly with token counts", () => {
    const usage = { input: 2_000_000, output: 0 };
    expect(estimateCostUsd("gemini", usage, "gemini-3.5-flash-lite")).toBeCloseTo(0.6, 6);
  });
});
