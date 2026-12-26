/**
 * The data surface the archive needs, and nothing else (ADR-0008 §5, docs/01 §9.4).
 *
 * Same split as `src/lib/atlas/repository.ts`: the interface lives here, PostgREST implements it
 * in `./supabase-repository.ts`, an in-memory double implements it in `./memory-repository.ts`,
 * and `./purge.ts` / `./service.ts` never import Supabase at all. That is what lets the cron
 * route's tests exercise a partial storage failure without a network.
 *
 * Every method throws on failure — the drain catches per row, so one unreachable object cannot
 * stop the queue behind it.
 */

/** One `archive_purge_queue` row, restricted to the columns the drain reads (docs/01 §9.3). */
export interface PurgeQueueRow {
  readonly id: number;
  readonly attachment_id: string;
  readonly task_id: string;
  /** Always `task-media` today; read from the row so a second bucket needs no code change. */
  readonly bucket_id: string;
  readonly storage_path: string;
  readonly thumb_path: string | null;
  readonly attempts: number;
}

export interface ArchiveRepository {
  /**
   * `select public.archive_done_tasks(older_than)` — service-role only. `null` means "use the
   * function's own default", which is the 7 days ADR-0008 fixed and the nightly `pg_cron` job
   * calls with no argument.
   */
  archiveDoneTasks(olderThan: string | null): Promise<number>;

  /**
   * Un-purged rows with `id > afterId`, oldest first. Keyset pagination rather than a plain
   * `limit`: a row that failed keeps `purged_at is null`, so an offset-free re-query would hand
   * back the same failures forever and the drain would never reach the rest of the queue.
   */
  pendingPurges(afterId: number, limit: number): Promise<PurgeQueueRow[]>;

  /** Delete storage objects. Deleting an object that is already gone is not an error. */
  removeObjects(bucket: string, paths: readonly string[]): Promise<void>;

  /** Drop the `task_attachments` row whose bytes have just been deleted (ADR-0008 §5). */
  deleteAttachment(attachmentId: string): Promise<void>;

  /** Stamp `purged_at = now()` and clear `last_error`. */
  markPurged(id: number, attempts: number): Promise<void>;

  /** Leave `purged_at` null so the next run retries; record why it failed. */
  markFailed(id: number, attempts: number, message: string): Promise<void>;
}
