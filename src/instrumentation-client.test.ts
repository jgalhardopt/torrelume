import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps Zod from trying `new Function`, which the CSP blocks and reports", async () => {
  const compiled = vi.fn();
  vi.stubGlobal("Function", compiled);

  await import("./instrumentation-client");
  const { z } = await import("zod");

  expect(z.object({ name: z.string() }).parse({ name: "x" })).toEqual({ name: "x" });
  expect(compiled).not.toHaveBeenCalled();
});
