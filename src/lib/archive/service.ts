/**
 * `POST /api/cron/archive` (ADR-0008 §5).
 *
 * Two steps, in this order and only this order:
 *
 *   a. `select public.archive_done_tasks()` — mark done/cancelled work older than the window
 *      (7 days by default) as archived. The function writes one `archived` `task_events` row
 *      per task and the `tasks_queue_archive_purge` trigger fills `archive_purge_queue`.
 *   b. drain that queue — delete the objects from `task-media`, delete the `task_attachments`
 *      rows, stamp `purged_at`.
 *
 * Marking before draining means a task archived by *this* run has its files removed by the same
 * run. The reverse order would always leave one night of bytes behind.
 *
 * Idempotent on both halves: (a) only touches tasks with `archived_at is null`, (b) only rows
 * with `purged_at is null`. Two runs in a row therefore cost one no-op query each, which is why
 * the pg_cron job (03:15) and the n8n workflow (03:30) can safely overlap.
 *
 * `handleArchiveCron` returns a plain status + body so the route handler in
 * `src/app/api/cron/archive/route.ts` only builds dependencies and logs.
 */
import { requireWebhookSecret } from "@/lib/auth/api-keys";
import { ApiError, toApiError } from "@/lib/auth/errors";
import type { ErrorEnvelope } from "@/lib/contracts/common";
import { drainPurgeQueue } from "./purge";
import type { ArchiveRepository } from "./repository";

/** The shared-secret header the scheduler sends. Compared in constant time, never logged. */
export const CRON_SECRET_HEADER = "X-Cron-Secret";

export interface ArchiveConfig {
  /** `CRON_SECRET`. Absent is a misconfiguration (500), not an authorisation failure (401). */
  readonly cronSecret: string | undefined;
  /**
   * A Postgres interval literal (`'30 days'`) passed to `archive_done_tasks`, or `null` to let
   * the function use its own `'7 days'` default. Left `null` in production so the window lives
   * in one place — the migration.
   */
  readonly olderThan: string | null;
}

export interface ArchiveDeps {
  readonly repo: ArchiveRepository;
  readonly config: ArchiveConfig;
}

/** The single structured log line this route writes (same contract as the monitor route). */
export interface ArchiveLog {
  readonly route: "cron.archive";
  readonly status: number;
  readonly archived: number;
  readonly purged: number;
  readonly failed: number;
  readonly error: string | null;
}

export interface ArchiveResponseBody {
  readonly archived: number;
  readonly purged: number;
  readonly failed: number;
}

export interface ArchiveOutcome {
  readonly status: number;
  readonly body: ArchiveResponseBody | ErrorEnvelope;
  readonly log: ArchiveLog;
}

const refuse = (error: ApiError): ArchiveOutcome => ({
  status: error.status,
  body: error.toEnvelope(),
  log: {
    route: "cron.archive",
    status: error.status,
    archived: 0,
    purged: 0,
    failed: 0,
    error: error.code,
  },
});

export async function handleArchiveCron(
  deps: ArchiveDeps,
  request: Request,
): Promise<ArchiveOutcome> {
  try {
    // `requireWebhookSecret` reports a missing secret as `SUPABASE_WEBHOOK_SECRET`, which would
    // be the wrong name in this log line; the check is duplicated here only for that message.
    if (!deps.config.cronSecret) throw ApiError.internal("CRON_SECRET is not configured");
    requireWebhookSecret(request.headers.get(CRON_SECRET_HEADER), deps.config.cronSecret);
  } catch (error) {
    return refuse(toApiError(error));
  }

  try {
    const archived = await deps.repo.archiveDoneTasks(deps.config.olderThan);
    const { purged, failed } = await drainPurgeQueue(deps.repo);

    return {
      status: 200,
      body: { archived, purged, failed },
      log: { route: "cron.archive", status: 200, archived, purged, failed, error: null },
    };
  } catch (error) {
    // The sweep itself failed (the drain never throws — it catches per row). Retrying is safe
    // and desirable, so answer 5xx and let the scheduler come back.
    return refuse(toApiError(error));
  }
}
