import { describe, expect, it, vi } from "vitest";

import { ACTION_OFFLINE_ERROR, safeAction } from "./safe-action";

describe("safeAction", () => {
  it("passes a resolved envelope through untouched", async () => {
    const ok = { ok: true as const };
    await expect(safeAction(async () => ok)).resolves.toBe(ok);
  });

  it("turns a rejected Server Action into the app's error envelope", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      safeAction(async () => {
        throw new Error("Failed to fetch");
      }),
    ).resolves.toEqual({ ok: false, error: ACTION_OFFLINE_ERROR });
    logged.mockRestore();
  });
});
