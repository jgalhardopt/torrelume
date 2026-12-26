import { describe, expect, it } from "vitest";
import { readNodeCoverUrl } from "./node-cover";

const SIGNED =
  "https://project.supabase.co/storage/v1/object/sign/project-covers/projects/p1/cover.thumb.webp?token=abc";

describe("readNodeCoverUrl", () => {
  it("reads the signed URL under either spelling", () => {
    expect(readNodeCoverUrl({ coverThumbUrl: SIGNED })).toBe(SIGNED);
    expect(readNodeCoverUrl({ cover_thumb_url: SIGNED })).toBe(SIGNED);
  });

  it("prefers the camelCase field when both are present", () => {
    expect(readNodeCoverUrl({ coverThumbUrl: SIGNED, cover_thumb_url: "https://other" })).toBe(
      SIGNED,
    );
  });

  it("treats an absent, empty or non-string field as no cover", () => {
    expect(readNodeCoverUrl({})).toBeNull();
    expect(readNodeCoverUrl({ coverThumbUrl: "" })).toBeNull();
    expect(readNodeCoverUrl({ coverThumbUrl: 42 })).toBeNull();
    expect(readNodeCoverUrl(null)).toBeNull();
    expect(readNodeCoverUrl("x")).toBeNull();
  });

  it("no longer reads a storage path — a path is not renderable now the bucket is private", () => {
    expect(readNodeCoverUrl({ coverThumbPath: "projects/p1/cover.thumb.webp" })).toBeNull();
    expect(readNodeCoverUrl({ cover_thumb_path: "projects/p1/cover.thumb.webp" })).toBeNull();
  });
});
