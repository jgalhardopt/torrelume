"use server";

/**
 * Every write the slide-over performs: task CRUD, subtasks, status moves and the
 * project's context/goals notes.
 *
 * Same four steps as `./projects.ts`, in the same order, for the same reasons:
 *   1. `getAdminUser()` — the authoritative gate (ADMIN_EMAIL **and** `profiles.role`), which
 *      returns an error envelope instead of throwing, because a thrown Server Action error
 *      reaches the browser as an opaque digest.
 *   2. Zod — everything here arrives from a client component, so it is untrusted input.
 *   3. The cookie-backed Supabase client, so the write is still subject to RLS (docs/01 §5).
 *   4. `revalidatePath('/')` — the canvas page re-renders, `useLiveGraph` adopts the fresh
 *      snapshot, and the optimistic state in the slide-over retires.
 *
 * On top of that, each mutation appends a `task_events` row with `actor = 'admin'` (docs/01 §3).
 * The event vocabulary is the one `src/lib/ingest/service.ts` already writes — `created` for an
 * insert, `update` for a field patch, `comment` for a note — plus `status`, which docs/01 §3
 * lists and which makes an explicit status move distinguishable from a generic patch. The
 * `tasks_log_status_change` trigger also records status moves, but it cannot see who acted and
 * attributes them to `system`; this event is the one that carries the actor.
 *
 * `deleteTask` is a soft delete, so the event rows survive; the `deleted` event also
 * carries the ids of the subtree deleted with the task, which is what `restoreTask` restores.
 */
import { tr } from "@/i18n/work";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  isoDatetimeSchema,
  taskPrioritySchema,
  uuidSchema,
  writableTaskStatusSchema,
} from "@/lib/contracts/common";
import type { Database, Json, TablesInsert, TablesUpdate } from "@/lib/db/types";
import { createClient } from "@/lib/supabase/server";
import { listAssignees } from "@/lib/people/assignees";
import { getAdminUser, getPerson, type Person } from "@/lib/supabase/session";
import { recordTaskEvents } from "@/lib/tasks/history";
import type { ActionError, ActionErrorCode, ActionResult } from "./projects";
import { dbErrorMessage, type DbErrorLike } from "@/lib/db/error-message";

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;
type TaskInsert = TablesInsert<"tasks">;
type TaskUpdate = TablesUpdate<"tasks">;
type AssigneeType = Database["public"]["Enums"]["assignee_type"];

/** `{ ok: true, id }` so the caller can select the row it just created. */
export type TaskMutationResult =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: ActionError };

const CANVAS_PATH = "/";

const UNAUTHORIZED = tr("Admin session required.");

const fail = (code: ActionErrorCode, message: string, details?: unknown): ActionError =>
  details === undefined ? { code, message } : { code, message, details };

const failure = (code: ActionErrorCode, message: string, details?: unknown) =>
  ({ ok: false, error: fail(code, message, details) }) as const;

/** `{ fieldErrors }`, the same flattening `src/lib/auth/errors.ts` uses for HTTP 422. */
const flatten = (error: z.ZodError): { fieldErrors: Record<string, string[]> } => ({
  fieldErrors: error.issues.reduce<Record<string, string[]>>((acc, issue) => {
    const key = issue.path.length === 0 ? "_" : issue.path.join(".");
    const bucket = acc[key];
    if (bucket) bucket.push(issue.message);
    else acc[key] = [issue.message];
    return acc;
  }, {}),
});

/* -------------------------------------------------------------------------- */
/* schemas                                                                    */
/* -------------------------------------------------------------------------- */

/** `check (char_length(title) between 1 and 200)` in docs/01 §3. */
const titleSchema = z.string().trim().min(1, tr("The title is required.")).max(200);
const markdownSchema = z.string().max(20_000);
const deadlineSchema = isoDatetimeSchema.nullable();
const sortOrderSchema = z.number().int().min(0).max(1_000_000);

const createTaskSchema = z.object({
  project_id: uuidSchema.nullable().default(null),
  parent_task_id: uuidSchema.nullable().default(null),
  title: titleSchema,
  description_md: markdownSchema.default(""),
  priority: taskPrioritySchema.default("medium"),
  deadline_at: deadlineSchema.default(null),
  assignee_id: uuidSchema.nullable().default(null),
  is_ai_blocker: z.boolean().default(false),
  sort_order: sortOrderSchema.default(0),
  /**
   * Repo pin. `undefined` = default to the project's primary repo (ordinal 1),
   * `null` = explicitly "nenhum" (board default workdir), an id = that repo.
   */
  repo_id: uuidSchema.nullable().optional(),
});

export type CreateTaskInput = z.input<typeof createTaskSchema>;

const updateTaskSchema = z
  .object({
    title: titleSchema.optional(),
    description_md: markdownSchema.optional(),
    priority: taskPrioritySchema.optional(),
    deadline_at: deadlineSchema.optional(),
    assignee_id: uuidSchema.nullable().optional(),
    is_ai_blocker: z.boolean().optional(),
    sort_order: sortOrderSchema.optional(),
    /** `null` = board default workdir; an id must belong to the task's project. */
    repo_id: uuidSchema.nullable().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, {
    message: tr("Nothing to change."),
  });

export type UpdateTaskInput = z.input<typeof updateTaskSchema>;

const subtaskSchema = createTaskSchema.omit({ project_id: true, parent_task_id: true });

export type CreateSubtaskInput = z.input<typeof subtaskSchema>;

const projectNotesSchema = z
  .object({
    context_md: markdownSchema.optional(),
    goals_md: markdownSchema.optional(),
  })
  .refine((notes) => Object.keys(notes).length > 0, { message: tr("Nothing to change.") });

export type ProjectNotesInput = z.input<typeof projectNotesSchema>;

/* -------------------------------------------------------------------------- */
/* helpers                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * `assignee_type` is derived from `agents.kind`, never taken from the client: the form only
 * sends an agent id, and an `ai` chip on a human agent (or the reverse) would corrupt both the
 * canvas heatmap and the Hermes bridge. `null` means "unassigned".
 */
async function resolveAssignee(
  supabase: SupabaseClient,
  person: Person,
  assigneeId: string | null,
): Promise<
  | {
      readonly ok: true;
      readonly columns: { assignee_type: AssigneeType; assignee_id: string | null };
    }
  | { readonly ok: false; readonly error: ActionError }
> {
  if (assigneeId === null) {
    return { ok: true, columns: { assignee_type: "unassigned", assignee_id: null } };
  }

  const { data: found, error } = await listAssignees(supabase, person, [assigneeId]);
  const data = found[0];

  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };
  if (data === undefined) return { ok: false, error: fail("not_found", tr("Assignee not found.")) };

  return {
    ok: true,
    columns: {
      assignee_type: data.kind === "ai" ? "ai" : "human",
      assignee_id: data.id,
    },
  };
}

/**
 * ADR-0017 — turn the client's repo intent into a validated `repo_id`.
 *
 *   - `undefined` → the project's primary repo (ordinal 1), or `null` when the project
 *     has none. "A task in a repo-linked project defaults to the repo it is about."
 *   - `null`      → the board default workdir (the torrelume repo), explicitly.
 *   - an id       → that repo, but only if it belongs to the task's project. The FK
 *     proves the row exists; this proves it is *this* project's.
 */
async function resolveTaskRepo(
  supabase: SupabaseClient,
  projectId: string | null,
  requested: string | null | undefined,
): Promise<{ ok: true; id: string | null } | { ok: false; error: ActionError }> {
  if (requested === null) return { ok: true, id: null };

  if (requested !== undefined) {
    const { data, error } = await supabase
      .from("project_repos")
      .select("id, project_id")
      .eq("id", requested)
      .maybeSingle();

    if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };
    if (data === null) return { ok: false, error: fail("not_found", tr("Repository not found.")) };
    if (data.project_id !== projectId) {
      return {
        ok: false,
        error: fail("validation_failed", tr("The repository does not belong to this project.")),
      };
    }
    return { ok: true, id: data.id };
  }

  if (projectId === null) return { ok: true, id: null };

  const { data, error } = await supabase
    .from("project_repos")
    .select("id")
    .eq("project_id", projectId)
    .order("ordinal", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };
  return { ok: true, id: data?.id ?? null };
}

/** The project's repo ids and its primary (ordinal 1), in one read, for `createTasks`. */
async function loadProjectRepoIds(
  supabase: SupabaseClient,
  projectId: string | null,
): Promise<
  | { readonly ok: true; readonly ids: ReadonlySet<string>; readonly primaryId: string | null }
  | { readonly ok: false; readonly error: ActionError }
> {
  if (projectId === null) return { ok: true, ids: new Set(), primaryId: null };

  const { data, error } = await supabase
    .from("project_repos")
    .select("id")
    .eq("project_id", projectId)
    .order("ordinal", { ascending: true });

  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };

  const rows = data ?? [];
  return {
    ok: true,
    ids: new Set(rows.map((row) => row.id)),
    primaryId: rows[0]?.id ?? null,
  };
}

const recordEvent = (
  supabase: SupabaseClient,
  person: Person,
  taskId: string,
  type: string,
  payload: Record<string, unknown>,
): Promise<void> => recordTaskEvents(supabase, person, [{ taskId, type, payload }]);

/** `inbox` is torrelume's own status for an unfiled task (docs/01 §2), as in the ingest service. */
const initialStatus = (projectId: string | null): Database["public"]["Enums"]["task_status"] =>
  projectId === null ? "inbox" : "todo";

/* -------------------------------------------------------------------------- */
/* actions                                                                    */
/* -------------------------------------------------------------------------- */

/** Create a task, optionally inside a project. Returns the new id for optimistic selection. */
export async function createTask(input: CreateTaskInput): Promise<TaskMutationResult> {
  const person = await getPerson();
  if (person === null) return failure("unauthorized", UNAUTHORIZED);

  const parsed = createTaskSchema.safeParse(input);
  if (!parsed.success) {
    return failure("validation_failed", tr("Invalid task."), flatten(parsed.error));
  }

  const supabase = await createClient();
  const assignee = await resolveAssignee(supabase, person, parsed.data.assignee_id);
  if (!assignee.ok) return { ok: false, error: assignee.error };

  // A subtask must live on the same project as its parent. `createTask` is exported and
  // callers send both ids, so without this a client could file a subtask onto a different cloud
  // and the parent/child tree would span projects.
  if (parsed.data.parent_task_id !== null) {
    const { data: parent, error: parentError } = await supabase
      .from("tasks")
      .select("id, project_id")
      .eq("id", parsed.data.parent_task_id)
      .is("deleted_at", null)
      .maybeSingle();

    if (parentError !== null) return failure("internal_error", dbErrorMessage(parentError));
    if (parent === null) return failure("not_found", tr("Parent task not found."));
    if (parent.project_id !== parsed.data.project_id) {
      return failure(
        "validation_failed",
        tr("The subtask must belong to the same project as the parent task."),
      );
    }
  }

  const repo = await resolveTaskRepo(supabase, parsed.data.project_id, parsed.data.repo_id);
  if (!repo.ok) return { ok: false, error: repo.error };

  const row: TaskInsert = {
    project_id: parsed.data.project_id,
    parent_task_id: parsed.data.parent_task_id,
    title: parsed.data.title,
    description_md: parsed.data.description_md,
    status: initialStatus(parsed.data.project_id),
    priority: parsed.data.priority,
    is_ai_blocker: parsed.data.is_ai_blocker,
    deadline_at: parsed.data.deadline_at,
    sort_order: parsed.data.sort_order,
    repo_id: repo.id,
    origin: "ui",
    ...assignee.columns,
  };

  const { data, error } = await supabase.from("tasks").insert(row).select("id").maybeSingle();

  if (error !== null) return failure("internal_error", dbErrorMessage(error));
  if (data === null) return failure("not_found", tr("Project not found."));

  await recordEvent(supabase, person, data.id, "created", {
    project_id: parsed.data.project_id,
    parent_task_id: parsed.data.parent_task_id,
    priority: parsed.data.priority,
    is_ai_blocker: parsed.data.is_ai_blocker,
    ...(repo.id === null ? {} : { repo_id: repo.id }),
  });

  revalidatePath(CANVAS_PATH);
  return { ok: true, id: data.id };
}

/** Patch the editable fields of one task. Every field is optional; at least one is required. */
export async function updateTask(id: string, patch: UpdateTaskInput): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return { ok: false, error: fail("unauthorized", UNAUTHORIZED) };

  const parsedId = uuidSchema.safeParse(id);
  if (!parsedId.success) {
    return { ok: false, error: fail("validation_failed", tr("Invalid task.")) };
  }

  const parsed = updateTaskSchema.safeParse(patch);
  if (!parsed.success) {
    return {
      ok: false,
      error: fail("validation_failed", tr("Invalid change."), flatten(parsed.error)),
    };
  }

  const supabase = await createClient();

  const columns: TaskUpdate = {};
  if (parsed.data.title !== undefined) columns.title = parsed.data.title;
  if (parsed.data.description_md !== undefined) columns.description_md = parsed.data.description_md;
  if (parsed.data.priority !== undefined) columns.priority = parsed.data.priority;
  if (parsed.data.deadline_at !== undefined) columns.deadline_at = parsed.data.deadline_at;
  if (parsed.data.is_ai_blocker !== undefined) columns.is_ai_blocker = parsed.data.is_ai_blocker;
  if (parsed.data.sort_order !== undefined) columns.sort_order = parsed.data.sort_order;

  if (parsed.data.assignee_id !== undefined) {
    const assignee = await resolveAssignee(supabase, person, parsed.data.assignee_id);
    if (!assignee.ok) return { ok: false, error: assignee.error };
    Object.assign(columns, assignee.columns);
  }

  if (parsed.data.repo_id !== undefined) {
    // The project match needs the task's own project; read it once for the validation.
    const { data: current, error: currentError } = await supabase
      .from("tasks")
      .select("project_id")
      .eq("id", id)
      .is("deleted_at", null)
      .maybeSingle();

    if (currentError !== null) {
      return { ok: false, error: fail("internal_error", dbErrorMessage(currentError)) };
    }
    if (current === null) {
      return { ok: false, error: fail("not_found", tr("Task not found.")) };
    }

    const repo = await resolveTaskRepo(supabase, current.project_id, parsed.data.repo_id);
    if (!repo.ok) return { ok: false, error: repo.error };
    columns.repo_id = repo.id;
  }

  const { data, error } = await supabase
    .from("tasks")
    .update(columns)
    .eq("id", id)
    .is("deleted_at", null)
    .select("id");

  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };
  // RLS filters silently: zero rows back means the task is gone or not ours.
  if ((data ?? []).length === 0) {
    return { ok: false, error: fail("not_found", tr("Task not found.")) };
  }

  await recordEvent(supabase, person, id, "update", { fields: Object.keys(columns) });

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/**
 * Accepts the text of a task that a colleague wrote, as it stands (ADR-0032 D7): the owner's agents may work
 * on it again. `seenAt` is the `updated_at` of the task on the owner's screen, so nobody's words are accepted
 * unread when they changed in the meantime. The owner's.
 */
export async function acceptTaskText(id: string, seenAt: string): Promise<ActionResult> {
  if ((await getAdminUser()) === null) {
    return { ok: false, error: fail("unauthorized", UNAUTHORIZED) };
  }
  const parsed = z.object({ id: uuidSchema, seenAt: isoDatetimeSchema }).safeParse({ id, seenAt });
  if (!parsed.success) {
    return { ok: false, error: fail("validation_failed", tr("Invalid task.")) };
  }
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("tasks")
    .update({ edited_by: null })
    .eq("id", parsed.data.id)
    .eq("updated_at", parsed.data.seenAt)
    .is("deleted_at", null)
    .select("id");
  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };
  if ((data ?? []).length === 0) {
    return failure("not_found", tr("The task changed in the meantime. Read it again."));
  }
  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/**
 * Move one task to another status. `inbox` is not writable — torrelume assigns it to unfiled
 * tasks itself (docs/02 §2) — so this takes the same enum the Agent API accepts.
 */
export async function setTaskStatus(
  id: string,
  status: z.infer<typeof writableTaskStatusSchema>,
): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return { ok: false, error: fail("unauthorized", UNAUTHORIZED) };

  const parsed = z.object({ id: uuidSchema, status: writableTaskStatusSchema }).safeParse({
    id,
    status,
  });
  if (!parsed.success) {
    return {
      ok: false,
      error: fail("validation_failed", tr("Invalid status."), flatten(parsed.error)),
    };
  }

  const supabase = await createClient();
  // `started_at` / `completed_at` are maintained by the `tasks_sync_lifecycle` trigger
  // (docs/01 §4), so only the status column is written here. Archived rows are excluded:
  // their status is settled work (ADR-0008) — the same guard as the row toggle in the UI.
  const { data, error } = await supabase
    .from("tasks")
    .update({ status: parsed.data.status })
    .eq("id", parsed.data.id)
    .is("deleted_at", null)
    .is("archived_at", null)
    .select("id");

  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };
  if ((data ?? []).length === 0) {
    return { ok: false, error: fail("not_found", tr("Task not found.")) };
  }

  await recordEvent(supabase, person, parsed.data.id, "status", { status: parsed.data.status });

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/**
 * Soft-delete a task. The row, its events and its history survive; `restoreTask` clears
 * the marker and the task reappears. Every read excludes `deleted_at is not null`.
 *
 * The whole subtree goes with it: a soft delete never fires the FK cascade, so the
 * children are marked with the parent, their ids recorded on the parent's `deleted` event, and
 * `restoreTask` restores exactly those. Without this, deleting a parent orphaned live children
 * that reappeared in the master list as `↳` rows under a dead parent.
 */

/** As many ids as fit in one request, and as `bulkRestoreTasks` takes back. */
const BRANCH_MAX = 200;

/**
 * Puts tasks in the bin, or takes them out. One statement for up to `BRANCH_MAX`: the database takes them
 * all or, when it refuses one row (an agent holds it, ADR-0032 D7), none. It refuses the owner nothing,
 * so only the owner may ask for more.
 */
async function setDeleted(
  supabase: SupabaseClient,
  ids: readonly string[],
  deletedAt: string | null,
): Promise<{ readonly ids: string[]; readonly error: DbErrorLike | null }> {
  const changed: string[] = [];
  for (let at = 0; at < ids.length; at += BRANCH_MAX) {
    const update = supabase
      .from("tasks")
      .update({ deleted_at: deletedAt })
      .in("id", ids.slice(at, at + BRANCH_MAX));
    const { data, error } = await (
      deletedAt === null ? update.not("deleted_at", "is", null) : update.is("deleted_at", null)
    ).select("id");
    if (error !== null) return { ids: changed, error };
    changed.push(...(data ?? []).map((row) => row.id));
  }
  return { ids: changed, error: null };
}

/**
 * The row rules filter without a word: for another person no row means the tasks are gone, or not theirs to
 * change, and that is no success. For the owner a second click on "Undo" stays one.
 */
const nothingChanged = (person: Person, ids: readonly string[]): boolean =>
  person.role === "member" && ids.length === 0;

/** `rootIds` and every live task below them, at any depth. */
async function wholeBranches(
  supabase: SupabaseClient,
  person: Person,
  rootIds: readonly string[],
): Promise<
  | { readonly ok: true; readonly ids: string[]; readonly below: string[] }
  | { readonly ok: false; readonly error: ActionError }
> {
  const found = new Set<string>();
  let frontier = [...rootIds];
  while (frontier.length > 0) {
    const { data, error } = await supabase
      .from("tasks")
      .select("id, parent_task_id")
      .in("parent_task_id", frontier)
      .is("deleted_at", null);
    if (error !== null) return { ok: false, error: branchError(error) };
    frontier = (data ?? [])
      .map((row) => row.id)
      .filter((id) => !found.has(id) && !rootIds.includes(id));
    for (const id of frontier) found.add(id);
    if (person.role === "member" && rootIds.length + found.size > BRANCH_MAX) {
      return failure(
        "validation_failed",
        tr("With their subtasks these are more than {BRANCH_MAX} tasks. Select fewer.", {
          BRANCH_MAX,
        }),
      );
    }
  }
  return { ok: true, ids: [...rootIds, ...found], below: [...found] };
}

/** The sentence for a branch the database refused. */
const branchError = (error: DbErrorLike): ActionError =>
  fail(
    "internal_error",
    /^(agent_holds_task|assignee_not_allowed)/.test(error.message ?? "")
      ? tr("One of these tasks, or of their subtasks, belongs to an agent. Nothing was changed.")
      : dbErrorMessage(error),
  );

export async function deleteTask(id: string): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return { ok: false, error: fail("unauthorized", UNAUTHORIZED) };

  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) {
    return { ok: false, error: fail("validation_failed", tr("Invalid task.")) };
  }

  const supabase = await createClient();
  const now = new Date().toISOString();

  // The subtree is read before the parent is marked, while the links are still live.
  const branch = await wholeBranches(supabase, person, [parsed.data]);
  if (!branch.ok) return branch;

  const { ids, error } = await setDeleted(supabase, branch.ids, now);
  if (error !== null) return { ok: false, error: branchError(error) };
  if (ids.length === 0) {
    return { ok: false, error: fail("not_found", tr("Task not found.")) };
  }

  // The ids on the event are what `restoreTask` uses to bring the subtree back.
  await recordEvent(supabase, person, parsed.data, "deleted", { children: branch.below });
  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/** Undo a soft-delete: clear `deleted_at` so the task returns with its history intact. */
export async function restoreTask(id: string): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return { ok: false, error: fail("unauthorized", UNAUTHORIZED) };

  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) {
    return { ok: false, error: fail("validation_failed", tr("Invalid task.")) };
  }

  const supabase = await createClient();

  // The latest `deleted` event carries the subtree that was deleted with the parent;
  // restoring the parent restores exactly those children (not one deleted independently earlier).
  const { data: eventRow, error: eventError } = await supabase
    .from("task_events")
    .select("payload")
    .eq("task_id", parsed.data)
    .eq("type", "deleted")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (eventError !== null) {
    return { ok: false, error: fail("internal_error", dbErrorMessage(eventError)) };
  }

  const payload = eventRow?.payload as Json | null;
  const rawChildren =
    payload !== null && typeof payload === "object" && "children" in payload
      ? payload.children
      : null;
  const children = Array.isArray(rawChildren)
    ? rawChildren.filter((child): child is string => typeof child === "string")
    : [];

  // A second undo must not bring back a subtask that was deleted by itself since.
  const { data: root, error: rootError } = await supabase
    .from("tasks")
    .select("id")
    .eq("id", parsed.data)
    .not("deleted_at", "is", null)
    .maybeSingle();
  if (rootError !== null) return { ok: false, error: branchError(rootError) };
  if (root === null) return { ok: false, error: fail("not_found", tr("Task not found.")) };

  const { ids, error } = await setDeleted(supabase, [parsed.data, ...children], null);
  if (error !== null) return { ok: false, error: branchError(error) };
  if (ids.length === 0) {
    return { ok: false, error: fail("not_found", tr("Task not found.")) };
  }

  await recordEvent(supabase, person, parsed.data, "restored", {});
  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* Bulk actions on a master-list selection                                    */
/* -------------------------------------------------------------------------- */

/** What a bulk delete gave back: more than a selection, because the subtasks went too. */
const restoreIdsSchema = z.array(uuidSchema).min(1).max(10_000);
const bulkIdsSchema = z.array(uuidSchema).min(1, tr("Select tasks.")).max(200);
const bulkPatchSchema = z
  .object({
    status: writableTaskStatusSchema.optional(),
    priority: taskPrioritySchema.optional(),
  })
  .refine((patch) => patch.status !== undefined || patch.priority !== undefined, {
    message: tr("Nothing to change."),
  });

/** The audit trail of a bulk edit: one event per task. */
const recordBulkEvent = (
  supabase: SupabaseClient,
  person: Person,
  taskIds: readonly string[],
  type: string,
  payload: Record<string, unknown>,
): Promise<void> =>
  recordTaskEvents(
    supabase,
    person,
    taskIds.map((taskId) => ({ taskId, type, payload: { bulk: true, ...payload } })),
  );

/** Set status and/or priority on many tasks at once. Only live rows are touched. */
export async function bulkUpdateTasks(
  ids: readonly string[],
  patch: unknown,
): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return { ok: false, error: fail("unauthorized", UNAUTHORIZED) };

  const parsedIds = bulkIdsSchema.safeParse(ids);
  const parsedPatch = bulkPatchSchema.safeParse(patch);
  if (!parsedIds.success) {
    return { ok: false, error: fail("validation_failed", tr("Invalid selection.")) };
  }
  if (!parsedPatch.success) {
    return { ok: false, error: fail("validation_failed", tr("Invalid change.")) };
  }

  const columns: TaskUpdate = {};
  if (parsedPatch.data.status !== undefined) columns.status = parsedPatch.data.status;
  if (parsedPatch.data.priority !== undefined) columns.priority = parsedPatch.data.priority;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("tasks")
    .update(columns)
    .in("id", [...parsedIds.data])
    .is("deleted_at", null)
    .is("archived_at", null)
    .select("id");

  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };

  const updatedIds = (data ?? []).map((row) => row.id);
  if (nothingChanged(person, updatedIds)) return failure("not_found", tr("Task not found."));
  await recordBulkEvent(supabase, person, updatedIds, "update", {
    fields: Object.keys(columns),
    ...(columns.status === undefined ? {} : { status: columns.status }),
    ...(columns.priority === undefined ? {} : { priority: columns.priority }),
  });

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/** Soft-delete many tasks (as `deleteTask` does) and return the ids so the caller can undo. */
export async function bulkDeleteTasks(
  ids: readonly string[],
): Promise<{ ok: true; ids: string[] } | { ok: false; error: ActionError }> {
  const person = await getPerson();
  if (person === null) return { ok: false, error: fail("unauthorized", UNAUTHORIZED) };

  const parsedIds = bulkIdsSchema.safeParse(ids);
  if (!parsedIds.success) {
    return { ok: false, error: fail("validation_failed", tr("Invalid selection.")) };
  }

  const supabase = await createClient();
  const now = new Date().toISOString();

  // Like `deleteTask`, the whole subtree goes and the undo restores all of it.
  const branch = await wholeBranches(supabase, person, parsedIds.data);
  if (!branch.ok) return branch;

  const { ids: deletedIds, error } = await setDeleted(supabase, branch.ids, now);
  if (error !== null) return { ok: false, error: branchError(error) };
  if (nothingChanged(person, deletedIds)) return failure("not_found", tr("Task not found."));

  await recordBulkEvent(supabase, person, deletedIds, "deleted", {});
  revalidatePath(CANVAS_PATH);
  return { ok: true, ids: deletedIds };
}

/** Undo `bulkDeleteTasks`. */
export async function bulkRestoreTasks(ids: readonly string[]): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return { ok: false, error: fail("unauthorized", UNAUTHORIZED) };

  const parsedIds = restoreIdsSchema.safeParse(ids);
  // One statement for another person, so that a refusal changes nothing; they cannot delete more than that.
  if (!parsedIds.success || (person.role === "member" && ids.length > BRANCH_MAX)) {
    return { ok: false, error: fail("validation_failed", tr("Invalid selection.")) };
  }

  const supabase = await createClient();
  const { ids: restoredIds, error } = await setDeleted(supabase, parsedIds.data, null);
  if (error !== null) return { ok: false, error: branchError(error) };
  if (nothingChanged(person, restoredIds)) return failure("not_found", tr("Task not found."));

  await recordBulkEvent(supabase, person, restoredIds, "restored", {});
  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* Batch create                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Add several tasks to one project at once.
 *
 * One statement, N rows. Not a loop over `createTask`: fifty tasks pasted from a meeting note
 * would be fifty round trips, fifty assignee lookups and fifty `revalidatePath` calls, and a
 * failure halfway through would leave half a list behind. Here the insert is atomic — Postgres
 * either takes the whole array or none of it — the agents are resolved once, and the canvas is
 * revalidated once at the end.
 *
 * Everything else is deliberately identical to `createTask`: the same schema per item (so a
 * batched task can never carry a field a single one could not), the same `assignee_type`
 * derivation from `agents.kind`, and one `task_events` `created` row per task with
 * `actor = 'admin'` — an audit trail that is missing for bulk work is not an audit trail.
 */
export type CreateTasksResult =
  | { readonly ok: true; readonly ids: readonly string[] }
  | { readonly ok: false; readonly error: ActionError };

/**
 * One paste, one batch. High enough for a real meeting's worth of actions, bounded all the same.
 * Not exported: a `"use server"` module may only export async functions (Next.js enforces it, and
 * `src/test/use-server-exports.test.ts` guards it here).
 */
const QUICK_TASKS_MAX = 100;

const quickTaskSchema = createTaskSchema.omit({ project_id: true, parent_task_id: true });

export type CreateTasksInput = z.input<typeof quickTaskSchema>;

const createTasksSchema = z.object({
  project_id: uuidSchema.nullable().default(null),
  items: z
    .array(quickTaskSchema)
    .min(1, tr("No tasks to create."))
    .max(QUICK_TASKS_MAX, tr("At most {QUICK_TASKS_MAX} tasks at a time.", { QUICK_TASKS_MAX })),
});

/**
 * `agents.kind` for every assignee mentioned in the batch, in one query. An id that matches no
 * agent fails the whole batch rather than silently creating unassigned tasks: the caller asked
 * for work to go to someone.
 */
async function resolveAssignees(
  supabase: SupabaseClient,
  person: Person,
  ids: readonly string[],
): Promise<
  | { readonly ok: true; readonly kinds: ReadonlyMap<string, AssigneeType> }
  | { readonly ok: false; readonly error: ActionError }
> {
  if (ids.length === 0) return { ok: true, kinds: new Map() };

  const { data, error } = await listAssignees(supabase, person, ids);
  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };

  const kinds = new Map<string, AssigneeType>();
  for (const agent of data) kinds.set(agent.id, agent.kind === "ai" ? "ai" : "human");

  for (const id of ids) {
    if (!kinds.has(id)) return { ok: false, error: fail("not_found", tr("Assignee not found.")) };
  }
  return { ok: true, kinds };
}

export async function createTasks(
  projectId: string | null,
  items: readonly CreateTasksInput[],
): Promise<CreateTasksResult> {
  const person = await getPerson();
  if (person === null) return failure("unauthorized", UNAUTHORIZED);

  const parsed = createTasksSchema.safeParse({ project_id: projectId, items });
  if (!parsed.success) {
    return failure("validation_failed", tr("Invalid tasks."), flatten(parsed.error));
  }

  const supabase = await createClient();
  const assigneeIds = [
    ...new Set(
      parsed.data.items
        .map((item) => item.assignee_id)
        .filter((id): id is string => id !== null && id !== undefined),
    ),
  ];

  const assignees = await resolveAssignees(supabase, person, assigneeIds);
  if (!assignees.ok) return { ok: false, error: assignees.error };

  // One lookup for the whole batch: every row shares the project, so the valid
  // repo set and the primary (ordinal 1) are the same for all of them.
  const repos = await loadProjectRepoIds(supabase, parsed.data.project_id);
  if (!repos.ok) return { ok: false, error: repos.error };

  // Resolve every row's `repo_id` up front so a foreign repo fails the whole batch before
  // any insert (the same all-or-nothing rule `createTasks` already applies to assignees).
  const resolvedRepoIds: (string | null)[] = [];
  for (const item of parsed.data.items) {
    if (item.repo_id === undefined) {
      resolvedRepoIds.push(repos.primaryId);
    } else if (item.repo_id === null) {
      resolvedRepoIds.push(null);
    } else if (repos.ids.has(item.repo_id)) {
      resolvedRepoIds.push(item.repo_id);
    } else {
      return failure("validation_failed", tr("The repository does not belong to this project."));
    }
  }

  const status = initialStatus(parsed.data.project_id);
  const rows: TaskInsert[] = parsed.data.items.map((item, index) => ({
    project_id: parsed.data.project_id,
    parent_task_id: null,
    title: item.title,
    description_md: item.description_md,
    status,
    priority: item.priority,
    is_ai_blocker: item.is_ai_blocker,
    deadline_at: item.deadline_at,
    // The order the lines were written in is the order they should sit in.
    sort_order: item.sort_order === 0 ? index : item.sort_order,
    repo_id: resolvedRepoIds[index] ?? null,
    origin: "ui",
    assignee_type:
      item.assignee_id === null
        ? "unassigned"
        : (assignees.kinds.get(item.assignee_id) ?? "unassigned"),
    assignee_id: item.assignee_id,
  }));

  const { data, error } = await supabase.from("tasks").insert(rows).select("id");

  if (error !== null) return failure("internal_error", dbErrorMessage(error));
  const created = data ?? [];
  if (created.length === 0) return failure("not_found", tr("Project not found."));

  await recordTaskEvents(
    supabase,
    person,
    created.map((row, index) => ({
      taskId: row.id,
      type: "created",
      payload: {
        batch: created.length,
        project_id: parsed.data.project_id,
        priority: rows[index]?.priority ?? "medium",
        is_ai_blocker: rows[index]?.is_ai_blocker ?? false,
      },
    })),
  );

  revalidatePath(CANVAS_PATH);
  return { ok: true, ids: created.map((row) => row.id) };
}

/**
 * Create a subtask under `parentTaskId`. The project is inherited from the parent rather than
 * taken from the client, so a subtask can never end up on a different cloud than its parent.
 */
export async function createSubtask(
  parentTaskId: string,
  input: CreateSubtaskInput,
): Promise<TaskMutationResult> {
  const person = await getPerson();
  if (person === null) return failure("unauthorized", UNAUTHORIZED);

  const parsedParent = uuidSchema.safeParse(parentTaskId);
  if (!parsedParent.success) return failure("validation_failed", tr("Invalid parent task."));

  const parsed = subtaskSchema.safeParse(input);
  if (!parsed.success) {
    return failure("validation_failed", tr("Invalid subtask."), flatten(parsed.error));
  }

  const supabase = await createClient();
  const { data: parent, error: parentError } = await supabase
    .from("tasks")
    .select("id, project_id, repo_id")
    .eq("id", parsedParent.data)
    .is("deleted_at", null)
    .maybeSingle();

  if (parentError !== null) return failure("internal_error", dbErrorMessage(parentError));
  if (parent === null)
    return failure("not_found", tr("Parent task not found.", undefined, "subtask"));

  return createTask({
    ...parsed.data,
    project_id: parent.project_id,
    parent_task_id: parent.id,
    // Inherit the parent's repo instead of falling back to the project primary.
    repo_id: parsed.data.repo_id === undefined ? parent.repo_id : parsed.data.repo_id,
  });
}

/**
 * The project's markdown notes: `context_md` ("what the project is") and `goals_md`
 * ("what done looks like"), docs/01 §3. Not a task, so no `task_events` row.
 */
export async function updateProjectNotes(
  projectId: string,
  notes: ProjectNotesInput,
): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return { ok: false, error: fail("unauthorized", UNAUTHORIZED) };

  const parsedId = uuidSchema.safeParse(projectId);
  if (!parsedId.success) {
    return { ok: false, error: fail("validation_failed", tr("Invalid project.")) };
  }

  const parsed = projectNotesSchema.safeParse(notes);
  if (!parsed.success) {
    return {
      ok: false,
      error: fail("validation_failed", tr("Invalid notes."), flatten(parsed.error)),
    };
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projects")
    .update(parsed.data)
    .eq("id", parsedId.data)
    .select("id");

  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };
  if ((data ?? []).length === 0) {
    return { ok: false, error: fail("not_found", tr("Project not found.")) };
  }

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}
