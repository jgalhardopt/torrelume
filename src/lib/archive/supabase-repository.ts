/**
 * The PostgREST implementation of `ArchiveRepository`.
 *
 * The client is passed in and must be the **service-role** one: `archive_done_tasks` is
 * `security definer` with EXECUTE granted to `service_role` alone (migration `000014`), and
 * `storage.objects` in `task-media` is admin-only. Nothing here reads an environment variable,
 * so a test can hand it a stub client.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/db/types";
import type { ArchiveRepository, PurgeQueueRow } from "./repository";

const PURGE_COLUMNS = "id, attachment_id, task_id, bucket_id, storage_path, thumb_path, attempts";

/** `last_error` is `text`; a PostgREST error string can be long, and nobody reads past this. */
const MAX_ERROR_LENGTH = 500;

function raise(what: string, message: string): never {
  throw new Error(`torrelume archive: ${what} — ${message}`);
}

export function createSupabaseArchiveRepository(
  client: SupabaseClient<Database>,
): ArchiveRepository {
  return {
    async archiveDoneTasks(olderThan): Promise<number> {
      const { data, error } = await client.rpc(
        "archive_done_tasks",
        olderThan === null ? {} : { older_than: olderThan },
      );

      if (error !== null) raise("archive_done_tasks", error.message);
      return typeof data === "number" ? data : 0;
    },

    async pendingPurges(afterId, limit): Promise<PurgeQueueRow[]> {
      const { data, error } = await client
        .from("archive_purge_queue")
        .select(PURGE_COLUMNS)
        .is("purged_at", null)
        .gt("id", afterId)
        .order("id", { ascending: true })
        .limit(limit);

      if (error !== null) raise("archive_purge_queue select", error.message);
      return data ?? [];
    },

    async removeObjects(bucket, paths): Promise<void> {
      const { error } = await client.storage.from(bucket).remove([...paths]);
      if (error !== null) raise(`storage remove (${bucket})`, error.message);
    },

    async deleteAttachment(attachmentId): Promise<void> {
      const { error } = await client.from("task_attachments").delete().eq("id", attachmentId);
      if (error !== null) raise("task_attachments delete", error.message);
    },

    async markPurged(id, attempts): Promise<void> {
      const { error } = await client
        .from("archive_purge_queue")
        .update({ purged_at: new Date().toISOString(), attempts, last_error: null })
        .eq("id", id);

      if (error !== null) raise("archive_purge_queue stamp", error.message);
    },

    async markFailed(id, attempts, message): Promise<void> {
      const { error } = await client
        .from("archive_purge_queue")
        .update({ attempts, last_error: message.slice(0, MAX_ERROR_LENGTH) })
        .eq("id", id);

      if (error !== null) raise("archive_purge_queue retry stamp", error.message);
    },
  };
}
