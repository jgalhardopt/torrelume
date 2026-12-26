/**
 * In-memory `ArchiveRepository` for the unit tests.
 *
 * It models exactly what the drain relies on — a queue paginated by `id`, a bucket of object
 * paths, the attachment rows — plus `failOn`, which is how the "one object cannot be deleted,
 * its row stays pending and the rest of the queue still drains" case is exercised without a
 * network.
 */
import type { ArchiveRepository, PurgeQueueRow } from "./repository";

export interface MemoryQueueRow {
  id: number;
  attachment_id: string;
  task_id: string;
  bucket_id: string;
  storage_path: string;
  thumb_path: string | null;
  attempts: number;
  purged_at: string | null;
  last_error: string | null;
}

export interface MemoryArchiveState {
  /** The whole queue, purged rows included, in insertion order. */
  queue: MemoryQueueRow[];
  /** Object paths still in the bucket. */
  objects: Set<string>;
  /** `task_attachments` ids still present. */
  attachments: Set<string>;
  /** Tasks marked by `archiveDoneTasks`, in call order. */
  archiveCalls: (string | null)[];
}

export interface MemoryArchiveOptions {
  /** Rows to seed the queue with. `id` defaults to the 1-based position. */
  readonly queue?: readonly Partial<MemoryQueueRow>[];
  /** How many tasks each `archiveDoneTasks()` call reports. */
  readonly archived?: number;
  /** Object paths whose deletion throws, e.g. a bucket outage on one file. */
  readonly failObjects?: readonly string[];
  /** Attachment ids whose row delete throws. */
  readonly failAttachments?: readonly string[];
  /** Make `archiveDoneTasks` throw, to exercise the 5xx branch. */
  readonly failArchive?: boolean;
}

const DEFAULT_BUCKET = "task-media";

export interface MemoryArchiveRepository extends ArchiveRepository {
  readonly state: MemoryArchiveState;
}

export function createMemoryArchiveRepository(
  options: MemoryArchiveOptions = {},
): MemoryArchiveRepository {
  const failObjects = new Set(options.failObjects ?? []);
  const failAttachments = new Set(options.failAttachments ?? []);

  const queue: MemoryQueueRow[] = (options.queue ?? []).map((row, index) => ({
    id: row.id ?? index + 1,
    attachment_id: row.attachment_id ?? `attachment-${index + 1}`,
    task_id: row.task_id ?? `task-${index + 1}`,
    bucket_id: row.bucket_id ?? DEFAULT_BUCKET,
    storage_path: row.storage_path ?? `tasks/task-${index + 1}/file-${index + 1}.webp`,
    thumb_path: row.thumb_path === undefined ? null : row.thumb_path,
    attempts: row.attempts ?? 0,
    purged_at: row.purged_at ?? null,
    last_error: row.last_error ?? null,
  }));

  const state: MemoryArchiveState = {
    queue,
    objects: new Set(
      queue.flatMap((row) =>
        row.thumb_path === null ? [row.storage_path] : [row.storage_path, row.thumb_path],
      ),
    ),
    attachments: new Set(queue.map((row) => row.attachment_id)),
    archiveCalls: [],
  };

  const find = (id: number): MemoryQueueRow => {
    const row = state.queue.find((candidate) => candidate.id === id);
    if (row === undefined) throw new Error(`memory archive: unknown queue row ${id}`);
    return row;
  };

  return {
    state,

    async archiveDoneTasks(olderThan): Promise<number> {
      state.archiveCalls.push(olderThan);
      if (options.failArchive === true) throw new Error("rpc archive_done_tasks failed");
      return options.archived ?? 0;
    },

    async pendingPurges(afterId, limit): Promise<PurgeQueueRow[]> {
      return state.queue
        .filter((row) => row.purged_at === null && row.id > afterId)
        .sort((a, b) => a.id - b.id)
        .slice(0, limit)
        .map(({ id, attachment_id, task_id, bucket_id, storage_path, thumb_path, attempts }) => ({
          id,
          attachment_id,
          task_id,
          bucket_id,
          storage_path,
          thumb_path,
          attempts,
        }));
    },

    async removeObjects(_bucket, paths): Promise<void> {
      for (const path of paths) {
        if (failObjects.has(path)) throw new Error(`storage remove failed: ${path}`);
      }
      // Only delete once every path in the batch is known to succeed, like a bucket call that
      // either happened or did not.
      for (const path of paths) state.objects.delete(path);
    },

    async deleteAttachment(attachmentId): Promise<void> {
      if (failAttachments.has(attachmentId)) {
        throw new Error(`task_attachments delete failed: ${attachmentId}`);
      }
      state.attachments.delete(attachmentId);
    },

    async markPurged(id, attempts): Promise<void> {
      const row = find(id);
      row.purged_at = new Date().toISOString();
      row.attempts = attempts;
      row.last_error = null;
    },

    async markFailed(id, attempts, message): Promise<void> {
      const row = find(id);
      row.attempts = attempts;
      row.last_error = message;
    },
  };
}
