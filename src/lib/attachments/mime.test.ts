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
} from "./mime";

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
