/**
 * @vitest-environment node
 *
 * The drain's own invariants: batching, the forward-only cursor, and the order in which
 * bytes, rows and stamps are written.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryArchiveRepository } from "./memory-repository";
import { PURGE_BATCH_SIZE, drainPurgeQueue, objectsOf } from "./purge";

const rows = (count: number, from = 1) =>
  Array.from({ length: count }, (_, index) => ({
    id: from + index,
    attachment_id: `att-${from + index}`,
    storage_path: `tasks/t/${from + index}.webp`,
  }));

beforeEach(() => {
  // The drain logs one warn line per failure; keep the test output clean.
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("drainPurgeQueue", () => {
  it("does nothing on an empty queue", async () => {
    const repo = createMemoryArchiveRepository();
    expect(await drainPurgeQueue(repo)).toEqual({ purged: 0, failed: 0 });
  });

  it("walks the whole queue in batches of 100", async () => {
    const repo = createMemoryArchiveRepository({ queue: rows(PURGE_BATCH_SIZE * 2 + 7) });
    const pending = vi.spyOn(repo, "pendingPurges");

    const outcome = await drainPurgeQueue(repo);

    expect(outcome).toEqual({ purged: 207, failed: 0 });
    // Three full-or-partial reads, each asking for the rows *after* the last id seen.
    expect(pending.mock.calls).toEqual([
      [0, PURGE_BATCH_SIZE],
      [PURGE_BATCH_SIZE, PURGE_BATCH_SIZE],
      [PURGE_BATCH_SIZE * 2, PURGE_BATCH_SIZE],
    ]);
    expect(repo.state.objects.size).toBe(0);
  });

  it("moves the cursor past a failed row instead of re-reading it forever", async () => {
    const repo = createMemoryArchiveRepository({
      queue: rows(PURGE_BATCH_SIZE + 1),
      failObjects: ["tasks/t/1.webp"],
    });

    const outcome = await drainPurgeQueue(repo);

    expect(outcome).toEqual({ purged: PURGE_BATCH_SIZE, failed: 1 });
    expect(repo.state.queue[0]?.purged_at).toBeNull();
    expect(repo.state.queue[0]?.last_error).toContain("tasks/t/1.webp");
  });

  it("keeps the attachment row when its bytes could not be deleted", async () => {
    const repo = createMemoryArchiveRepository({
      queue: [{ attachment_id: "att-1", storage_path: "tasks/t/1.webp" }],
      failObjects: ["tasks/t/1.webp"],
    });

    await drainPurgeQueue(repo);

    expect(repo.state.attachments.has("att-1")).toBe(true);
  });

  it("leaves the row pending when the bytes went but the attachment row did not", async () => {
    const repo = createMemoryArchiveRepository({
      queue: [{ attachment_id: "att-1", storage_path: "tasks/t/1.webp" }],
      failAttachments: ["att-1"],
    });

    expect(await drainPurgeQueue(repo)).toEqual({ purged: 0, failed: 1 });
    // Bytes first, row second: the bytes are gone and the retry is a harmless no-op on them.
    expect(repo.state.objects.size).toBe(0);
    expect(repo.state.queue[0]?.purged_at).toBeNull();
  });

  it("survives a repository that cannot even record the failure", async () => {
    const repo = createMemoryArchiveRepository({
      queue: [{ attachment_id: "att-1", storage_path: "tasks/t/1.webp" }],
      failObjects: ["tasks/t/1.webp"],
    });
    vi.spyOn(repo, "markFailed").mockRejectedValue(new Error("queue unreachable"));

    expect(await drainPurgeQueue(repo)).toEqual({ purged: 0, failed: 1 });
  });
});

describe("objectsOf", () => {
  it("includes the thumb only when the attachment had one", () => {
    const base = { id: 1, attachment_id: "a", task_id: "t", bucket_id: "task-media", attempts: 0 };
    expect(objectsOf({ ...base, storage_path: "a.webp", thumb_path: null })).toEqual(["a.webp"]);
    expect(objectsOf({ ...base, storage_path: "a.webp", thumb_path: "a.thumb.webp" })).toEqual([
      "a.webp",
      "a.thumb.webp",
    ]);
  });
});
