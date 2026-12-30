/**
 * @vitest-environment node
 *
 * A settings read that throws is `{ ok: false }` (drawn as that section's error), a read
 * that returns nothing is `{ ok: true }` with its empty value (drawn as the empty state).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/log", () => ({ log: vi.fn() }));

import { attempt } from "./attempt";

describe("attempt", () => {
  it("a loader that returns an empty list is ok", async () => {
    expect(await attempt("tags", async () => [])).toEqual({ ok: true, value: [] });
  });

  it("a loader that throws is not ok", async () => {
    expect(
      await attempt("tags", async () => {
        throw new Error("boom");
      }),
    ).toEqual({ ok: false });
  });
});
