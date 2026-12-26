/**
 * Draining `archive_purge_queue` (ADR-0008 §5).
 *
 * The trigger in `20260916000014_archive.sql` queues every byte-owning attachment of a task the
 * moment it is archived; this is the other half of that contract — the part that actually stops
 * paying for the bytes.
 *
 * Three rules shape the loop:
 *
 * 1. **Bytes first, row second, stamp last.** The same order `deleteAttachment` uses in
 *    `src/actions/attachments.ts`. If the object delete succeeds and the row delete does not,
 *    the retry removes nothing (deleting an absent object is a no-op) and still clears the row;
 *    the reverse order would leave bytes with nothing in the schema pointing at them, which is
 *    the exact leak the queue exists to prevent.
 * 2. **A failure is per row.** One unreachable object must not stop the queue behind it, so the
 *    row keeps `purged_at is null`, gains an `attempts` and a `last_error`, and is retried by the
 *    next run. Nothing is ever dropped.
 * 3. **The cursor only moves forward.** Failures stay pending by design, so re-querying
 *    "`purged_at is null`, limit 100" would hand back the same failures forever. Pagination is
 *    keyset on `id`, which walks past them.
 */
import { log } from "@/lib/log";
import type { ArchiveRepository, PurgeQueueRow } from "./repository";

/** One round trip per 100 queued objects. */
export const PURGE_BATCH_SIZE = 100;

/**
 * Ceiling on rounds, so a repository that keeps returning rows can never spin a request
 * forever. 50 × 100 = 5 000 attachments per run, far more than a nightly sweep can produce;
 * anything left over is simply drained by the next run.
 */
export const MAX_PURGE_BATCHES = 50;

export interface PurgeOutcome {
  /** Rows whose bytes are gone and whose `purged_at` is now stamped. */
  readonly purged: number;
  /** Rows left pending for the next run. */
  readonly failed: number;
}

const nonEmpty = (path: string | null): path is string =>
  typeof path === "string" && path.length > 0;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** `storage_path` plus `thumb_path` when the attachment carried an optimised derivative. */
export const objectsOf = (row: PurgeQueueRow): string[] =>
  [row.storage_path, row.thumb_path].filter(nonEmpty);

async function purgeRow(repo: ArchiveRepository, row: PurgeQueueRow): Promise<void> {
  const objects = objectsOf(row);
  if (objects.length > 0) await repo.removeObjects(row.bucket_id, objects);
  await repo.deleteAttachment(row.attachment_id);
  await repo.markPurged(row.id, row.attempts + 1);
}

/**
 * Walk the queue to the end (or to `MAX_PURGE_BATCHES`) and return what happened.
 *
 * Shared by `POST /api/cron/archive` and the admin's `purgeArchiveNow()` action, so "purge now"
 * and the nightly job are the same code path — there is only one place where bytes are deleted.
 */
export async function drainPurgeQueue(repo: ArchiveRepository): Promise<PurgeOutcome> {
  let cursor = 0;
  let purged = 0;
  let failed = 0;

  for (let round = 0; round < MAX_PURGE_BATCHES; round += 1) {
    const rows = await repo.pendingPurges(cursor, PURGE_BATCH_SIZE);
    if (rows.length === 0) break;

    for (const row of rows) {
      if (row.id > cursor) cursor = row.id;

      try {
        await purgeRow(repo, row);
        purged += 1;
      } catch (error) {
        failed += 1;
        const message = messageOf(error);

        log("warn", "archive.purge", {
          queue_id: row.id,
          attachment_id: row.attachment_id,
          task_id: row.task_id,
          attempts: row.attempts + 1,
          message,
        });

        // The row must stay pending even if recording *why* it failed also fails.
        try {
          await repo.markFailed(row.id, row.attempts + 1, message);
        } catch (markError) {
          log("error", "archive.purge", {
            queue_id: row.id,
            message: `markFailed: ${messageOf(markError)}`,
          });
        }
      }
    }

    if (rows.length < PURGE_BATCH_SIZE) break;
  }

  return { purged, failed };
}
