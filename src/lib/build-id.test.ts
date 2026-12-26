import { describe, expect, it } from "vitest";

import { isChunkLoadError, isNewerBuild } from "./build-id";

describe("isNewerBuild", () => {
  it("is false when the ids are equal", () => expect(isNewerBuild("a1", "a1")).toBe(false));
  it("is false when either id is unknown", () => {
    expect(isNewerBuild("", "a1")).toBe(false);
    expect(isNewerBuild("a1", "")).toBe(false);
    expect(isNewerBuild("a1", null)).toBe(false);
    expect(isNewerBuild("a1", undefined)).toBe(false);
  });
  it("is true when they differ", () => expect(isNewerBuild("a1", "b2")).toBe(true));
});

describe("isChunkLoadError", () => {
  it("recognises the deploy-time chunk failures", () => {
    expect(isChunkLoadError(Object.assign(new Error("x"), { name: "ChunkLoadError" }))).toBe(true);
    expect(
      isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: /a.js")),
    ).toBe(true);
    expect(isChunkLoadError("Loading chunk 123 failed.")).toBe(true);
  });
  it("ignores everything else", () => {
    expect(isChunkLoadError(new Error("boom"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});
