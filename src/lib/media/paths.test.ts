import { describe, expect, it } from "vitest";
import * as paths from "./paths";
import {
  COVERS_BUCKET,
  TASK_MEDIA_BUCKET,
  attachmentPaths,
  coverPaths,
  extensionForType,
  isCoverPath,
} from "./paths";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TASK = "22222222-2222-4222-8222-222222222222";
const ATTACHMENT = "33333333-3333-4333-8333-333333333333";

describe("coverPaths", () => {
  it("is deterministic: one project, one cover object, one thumb object", () => {
    expect(coverPaths(PROJECT)).toEqual({
      dir: `projects/${PROJECT}`,
      path: `projects/${PROJECT}/cover.webp`,
      thumbPath: `projects/${PROJECT}/cover.thumb.webp`,
    });
    expect(coverPaths(PROJECT)).toEqual(coverPaths(PROJECT));
  });

  it("honours a fallback extension but never lets one escape the object name", () => {
    expect(coverPaths(PROJECT, "jpg").path).toBe(`projects/${PROJECT}/cover.jpg`);
    expect(coverPaths(PROJECT, "../../etc/passwd").path).toBe(`projects/${PROJECT}/cover.bin`);
    expect(coverPaths(PROJECT, "webp", "jpg").thumbPath).toBe(
      `projects/${PROJECT}/cover.thumb.jpg`,
    );
  });
});

describe("extensionForType", () => {
  it("maps the image types the pipeline can produce and collapses the rest", () => {
    expect(extensionForType("image/webp")).toBe("webp");
    expect(extensionForType("image/jpeg; charset=binary")).toBe("jpg");
    expect(extensionForType("IMAGE/PNG")).toBe("png");
    expect(extensionForType("application/zip")).toBe("bin");
  });
});

describe("isCoverPath", () => {
  it("accepts only the two objects this project's cover can live at", () => {
    expect(isCoverPath(PROJECT, `projects/${PROJECT}/cover.webp`)).toBe(true);
    expect(isCoverPath(PROJECT, `projects/${PROJECT}/cover.thumb.webp`)).toBe(true);
    expect(isCoverPath(PROJECT, `projects/other/cover.webp`)).toBe(false);
    expect(isCoverPath(PROJECT, `projects/${PROJECT}/../secret.webp`)).toBe(false);
  });
});

describe("buckets", () => {
  it("names both private buckets and exposes no URL builder at all", () => {
    expect(COVERS_BUCKET).toBe("project-covers");
    expect(TASK_MEDIA_BUCKET).toBe("task-media");

    // `20260916000020_covers_private.sql` closed the public read path, so a module that can
    // hand the browser a cover URL derived from a path would be a way back around it.
    expect(paths).not.toHaveProperty("publicCoverUrl");
    expect(paths).not.toHaveProperty("publicCoverUrlOrNull");
    expect(paths).not.toHaveProperty("publicStorageUrl");
    expect(paths).not.toHaveProperty("withCacheBust");
  });
});

// Unlike a cover, an attachment path is keyed by the row id, because one task holds
// many attachments.
describe("attachmentPaths", () => {
  it("names both objects after the attachment row inside the task's prefix", () => {
    expect(attachmentPaths(TASK, ATTACHMENT)).toEqual({
      dir: `tasks/${TASK}`,
      path: `tasks/${TASK}/${ATTACHMENT}.webp`,
      thumbPath: `tasks/${TASK}/${ATTACHMENT}.thumb.webp`,
    });
    expect(attachmentPaths(TASK, ATTACHMENT, "pdf").path).toBe(`tasks/${TASK}/${ATTACHMENT}.pdf`);
  });

  it("refuses to let an extension escape the object name", () => {
    expect(attachmentPaths(TASK, ATTACHMENT, "../../evil").path).toBe(
      `tasks/${TASK}/${ATTACHMENT}.bin`,
    );
  });
});
