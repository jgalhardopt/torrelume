"use server";

/**
 * The archive, from the UI side (ADR-0008 §5, docs/01 §9.4).
 *
 * `archive_done_tasks()` runs nightly and needs no help; these four actions exist for the three
 * things a schedule cannot do:
 *
 *   - **archive early.** the owner finished something today and does not want to wait a week for its
 *     client assets to leave the bucket. `archiveTask` is the same state change the function
 *     makes — `archived_at = now()` on a done/cancelled task, one `archived` `task_events` row —
 *     so the `tasks_queue_archive_purge` trigger queues the files either way.
 *   - **undo.** `unarchiveTask` clears `archived_at`. It cannot bring the files back: by the time
 *     anyone notices, the purge may already have deleted them, and the queue row keeps its
 *     `purged_at` stamp, so re-archiving will not re-queue anything (`on conflict do nothing`).
 *     The UI says so before and after.
 *   - **drain now.** `purgeArchiveNow` runs the *same* `drainPurgeQueue` the cron route runs, so
 *     "purgar agora" and 03:30 are one code path, not two.
 *
 * Plus `listArchivedTasks`, because the live snapshot deliberately excludes archived tasks
 * (`src/lib/data/loaders.ts`) — the archive view has to ask for them explicitly.
 *
 * Same four steps as the rest of `src/actions`: `getAdminUser()` first, Zod second, the
 * cookie-backed client (so RLS still applies) third, `revalidatePath('/')` last. The one
 * exception is `purgeArchiveNow`, which needs the service role to touch `task-media` — the admin
 * gate above it *is* the authorisation, exactly as in `./attachments.ts`.
 */
import { tr } from "@/i18n/work";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { drainPurgeQueue } from "@/lib/archive/purge";
import { createSupabaseArchiveRepository } from "@/lib/archive/supabase-repository";
import { uuidSchema } from "@/lib/contracts/common";
import type { TaskRow } from "@/lib/data/types";
import type { Json } from "@/lib/db/types";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getAdminUser } from "@/lib/supabase/session";
import type { ActionError, ActionErrorCode, ActionResult } from "./projects";
import { dbErrorMessage } from "@/lib/db/error-message";

const CANVAS_PATH = "/";

/** docs/01 §3 — `task_events.actor`: 'admin' for anything done from the torrelume UI. */
const ADMIN_ACTOR = "admin";

const UNAUTHORIZED = tr("Admin session required.");

/** The archive view never needs more than this on screen at once. */
const DEFAULT_LIMIT = 500;

/** docs/01 §9.4 — the event type `archive_done_tasks()` writes, reused for a manual archive. */
const ARCHIVED_EVENT = "archived";
const UNARCHIVED_EVENT = "unarchived";

const fail = (code: ActionErrorCode, message: string, details?: unknown): ActionError =>
  details === undefined ? { code, message } : { code, message, details };

const flatten = (error: z.ZodError): { fieldErrors: Record<string, string[]> } => ({
  fieldErrors: error.issues.reduce<Record<string, string[]>>((acc, issue) => {
    const key = issue.path.length === 0 ? "_" : issue.path.join(".");
    const bucket = acc[key];
    if (bucket) bucket.push(issue.message);
    else acc[key] = [issue.message];
    return acc;
  }, {}),
});

export type ListArchivedResult =
  | { readonly ok: true; readonly tasks: readonly TaskRow[] }
  | { readonly ok: false; readonly error: ActionError };

export type PurgeArchiveResult =
  | { readonly ok: true; readonly purged: number; readonly failed: number }
  | { readonly ok: false; readonly error: ActionError };

/** `"inbox"` is the master list's sentinel for `project_id is null` (`./master-list/filters`). */
const INBOX_VALUE = "inbox";

const archivedFiltersSchema = z.object({
  projectId: z.union([uuidSchema, z.literal(INBOX_VALUE)]).nullish(),
  limit: z.number().int().min(1).max(1000).optional(),
});

export type ArchivedTaskFilters = z.input<typeof archivedFiltersSchema>;

/* -------------------------------------------------------------------------- */
/* 1 — read                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Archived tasks, newest archive first.
 *
 * Deliberately *not* `getGraph({ includeArchived: true })`: that flag widens the live list to
 * include archived rows, while the archive view wants the complement — `archived_at is not
 * null` and nothing else. The remaining filters (assignee, status, text, tag) are applied
 * client-side by `matchesFilters`, so toggling them does not re-query.
 */
export async function listArchivedTasks(
  filters: ArchivedTaskFilters = {},
): Promise<ListArchivedResult> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: fail("unauthorized", UNAUTHORIZED) };

  const parsed = archivedFiltersSchema.safeParse(filters);
  if (!parsed.success) {
    return {
      ok: false,
      error: fail("validation_failed", tr("Invalid filter."), flatten(parsed.error)),
    };
  }

  const supabase = await createClient();
  let query = supabase
    .from("tasks")
    .select("*")
    .not("archived_at", "is", null)
    .is("deleted_at", null)
    .order("archived_at", { ascending: false })
    .limit(parsed.data.limit ?? DEFAULT_LIMIT);

  const { projectId } = parsed.data;
  if (projectId === INBOX_VALUE) query = query.is("project_id", null);
  else if (typeof projectId === "string") query = query.eq("project_id", projectId);

  const { data, error } = await query;
  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };

  return { ok: true, tasks: data ?? [] };
}

/* -------------------------------------------------------------------------- */
/* 2 — archive / restore                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Archive one finished task now, instead of waiting for the nightly sweep.
 *
 * The status guard mirrors the function's own `where`: only `done` and `cancelled` can be
 * archived, because archiving is what makes the files disappear and open work still needs them.
 * Already-archived is success, not an error — two clicks must not produce two event rows.
 */
export async function archiveTask(id: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: fail("unauthorized", UNAUTHORIZED) };

  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return { ok: false, error: fail("validation_failed", tr("Invalid task.")) };

  const supabase = await createClient();
  const { data: task, error: lookupError } = await supabase
    .from("tasks")
    .select("id, status, archived_at")
    .eq("id", parsed.data)
    .is("deleted_at", null)
    .maybeSingle();

  if (lookupError !== null)
    return { ok: false, error: fail("internal_error", dbErrorMessage(lookupError)) };
  if (task === null) return { ok: false, error: fail("not_found", tr("Task not found.")) };
  if (task.archived_at !== null) return { ok: true };

  if (task.status !== "done" && task.status !== "cancelled") {
    return {
      ok: false,
      error: fail("validation_failed", tr("Only done or canceled tasks can be archived.")),
    };
  }

  const archivedAt = new Date().toISOString();
  const { data, error } = await supabase
    .from("tasks")
    .update({ archived_at: archivedAt })
    .eq("id", parsed.data)
    .is("archived_at", null)
    .is("deleted_at", null)
    .select("id");

  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };
  if ((data ?? []).length === 0) {
    // The row was live and archivable a moment ago, so zero rows here means a concurrent
    // writer (another tab, or the nightly sweep) won the conditional update. That is success, not
    // "not_found"; reporting an error for work that is now archived was misleading.
    return { ok: true };
  }

  await recordEvent(supabase, parsed.data, ARCHIVED_EVENT, { manual: true });

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/**
 * Bring a task back out of the archive.
 *
 * Only `archived_at` is cleared, and the `unarchived` event is what keeps the task out of the next
 * nightly sweep: `archive_done_tasks()` leaves a task alone for its window after a restore (migration
 * 20261226000141). Its attachments are not restored — the purge is irreversible by
 * design (ADR-0008: the *files* go, the history stays), and the caller is
 * expected to have said so in the UI before this ran.
 */
export async function unarchiveTask(id: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: fail("unauthorized", UNAUTHORIZED) };

  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return { ok: false, error: fail("validation_failed", tr("Invalid task.")) };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("tasks")
    .update({ archived_at: null })
    .eq("id", parsed.data)
    .is("deleted_at", null)
    .select("id");

  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };
  if ((data ?? []).length === 0) {
    return { ok: false, error: fail("not_found", tr("Task not found.")) };
  }

  await recordEvent(supabase, parsed.data, UNARCHIVED_EVENT, { manual: true });

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* 3 — purge                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Drain `archive_purge_queue` immediately, with the service role.
 *
 * Identical to what `POST /api/cron/archive` does in its second step — same `drainPurgeQueue`,
 * same repository — so there is exactly one implementation of "delete the bytes". It does *not*
 * run `archive_done_tasks`: that sweep is the schedule's job and a manual purge should only ever
 * affect tasks already in the archive.
 */
export async function purgeArchiveNow(): Promise<PurgeArchiveResult> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: fail("unauthorized", UNAUTHORIZED) };

  const repo = createSupabaseArchiveRepository(createServiceClient());

  try {
    const { purged, failed } = await drainPurgeQueue(repo);
    revalidatePath(CANVAS_PATH);
    return { ok: true, purged, failed };
  } catch (error) {
    // The repository's "torrelume archive: <what> — <raw>" goes to the log, not the screen.
    console.error(
      error instanceof Error ? error.message : `torrelume archive: purge failed — ${String(error)}`,
    );
    return {
      ok: false,
      error: fail("internal_error", tr("The purge failed. Try again in a moment.")),
    };
  }
}

/* -------------------------------------------------------------------------- */
/* helpers                                                                    */
/* -------------------------------------------------------------------------- */

type Client = Awaited<ReturnType<typeof createClient>>;

/**
 * Append a `task_events` row. A failed event must not fail the mutation that already
 * committed — the UI would revert a write the database kept — so it is reported and swallowed.
 */
async function recordEvent(
  supabase: Client,
  taskId: string,
  type: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const { error } = await supabase.from("task_events").insert({
    task_id: taskId,
    type,
    actor: ADMIN_ACTOR,
    payload: { via: "ui", ...payload } as Json,
  });

  if (error !== null)
    console.error(`torrelume archive: task_events insert failed — ${error.message}`);
}
