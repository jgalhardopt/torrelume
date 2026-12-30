import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import {
  MAX_ATTACHMENT_BYTES,
  attachmentLabel,
  baseMime,
  extensionForMime,
  formatBytes,
  glyphForMime,
  isAllowedAttachmentMime,
  isImageMime,
  STORED_MIMES,
  storedMime,
} from "./mime";

describe("storedMime", () => {
  it("never stores a file as something that a browser would run", () => {
    for (const mime of ["text/html", "TEXT/HTML; charset=utf-8", "text/xml", "image/svg+xml"]) {
      expect(storedMime(mime), mime).toBe("text/plain");
    }
    for (const mime of ["application/xhtml+xml", "image/heic", "image/png;x,text/html", ""]) {
      expect(["application/octet-stream", "image/png"], mime).toContain(storedMime(mime));
    }
    expect(storedMime("application/pdf")).toBe("application/pdf");
  });

  it("has the same list as the bucket", () => {
    const sql = readFileSync("supabase/migrations/20261227000166_after_the_review.sql", "utf8");
    const list = /allowed_mime_types = array\[([^\]]+)\]/.exec(sql)?.[1] ?? "";
    expect(list.match(/[a-z]+\/[a-z-]+/g)?.sort()).toEqual([...STORED_MIMES].sort());
  });
});

describe("extensionForMime", () => {
  it("maps the types the bucket accepts", () => {
    expect(extensionForMime("image/webp")).toBe("webp");
    expect(extensionForMime("image/jpeg")).toBe("jpg");
    expect(extensionForMime("application/pdf")).toBe("pdf");
    expect(extensionForMime("text/markdown")).toBe("md");
  });

  it("collapses anything unknown to `bin` so an object name stays a single segment", () => {
    expect(extensionForMime("application/x-evil")).toBe("bin");
    expect(extensionForMime("../../etc/passwd")).toBe("bin");
    expect(extensionForMime("")).toBe("bin");
  });

  it("ignores charset parameters", () => {
    expect(baseMime("text/plain; charset=utf-8")).toBe("text/plain");
    expect(extensionForMime("text/plain; charset=utf-8")).toBe("txt");
  });
});

describe("isAllowedAttachmentMime", () => {
  it("mirrors the bucket's allow-list", () => {
    expect(isAllowedAttachmentMime("image/png")).toBe(true);
    expect(isAllowedAttachmentMime("text/csv")).toBe(true);
    expect(isAllowedAttachmentMime("application/pdf")).toBe(true);
    expect(isAllowedAttachmentMime("application/zip")).toBe(false);
    expect(isAllowedAttachmentMime("video/mp4")).toBe(false);
  });

  it("separates images from everything else", () => {
    expect(isImageMime("image/avif")).toBe(true);
    expect(isImageMime("application/pdf")).toBe(false);
  });
});

describe("glyphForMime", () => {
  it("gives one short badge per family, and a fallback for null", () => {
    expect(glyphForMime("image/png")).toBe("IMG");
    expect(glyphForMime("application/pdf")).toBe("PDF");
    expect(glyphForMime("text/plain")).toBe("TXT");
    expect(glyphForMime(null)).toBe("FIC");
  });
});

describe("formatBytes", () => {
  it("scales and uses a pt-PT decimal comma", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1,5 KB");
    expect(formatBytes(MAX_ATTACHMENT_BYTES)).toBe("10,0 MB");
  });

  it("degrades instead of printing NaN", () => {
    expect(formatBytes(null)).toBe("—");
    expect(formatBytes(-1)).toBe("—");
  });
});

describe("attachmentLabel", () => {
  it("falls back when the label is missing or blank", () => {
    expect(attachmentLabel("  relatório.pdf ", "Ficheiro")).toBe("relatório.pdf");
    expect(attachmentLabel("   ", "Ficheiro")).toBe("Ficheiro");
    expect(attachmentLabel(null, "Ficheiro")).toBe("Ficheiro");
  });
});
