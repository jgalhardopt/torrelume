import { describe, expect, it } from "vitest";

import { GET } from "./route";

describe("GET /api/version", () => {
  it("answers { build } uncached", async () => {
    const response = GET();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ build: expect.any(String) });
  });
});
