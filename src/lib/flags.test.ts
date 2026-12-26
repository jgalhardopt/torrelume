import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The realtime flag is a kill-switch, not an opt-in: unset must mean "on", or a
 * deployment that never set the variable would silently lose live updates.
 */

async function loadFlags(value: string): Promise<typeof import("./flags")> {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_FLAG_REALTIME", value);
  return import("./flags");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("flags", () => {
  it("keeps realtime on when the env var is unset", async () => {
    const { flags } = await loadFlags("");
    expect(flags.realtime).toBe(true);
  });

  it("turns realtime off only for an explicit 0/false", async () => {
    expect((await loadFlags("0")).flags.realtime).toBe(false);
    expect((await loadFlags("false")).flags.realtime).toBe(false);
  });

  it("keeps realtime on for any other value", async () => {
    expect((await loadFlags("1")).flags.realtime).toBe(true);
    expect((await loadFlags("true")).flags.realtime).toBe(true);
  });
});
