"use server";

/**
 * Hand a task to an AI agent over the Hermes bridge (docs/02 §6.1 `torrelume-kanban`).
 *
 * Same four-step shape as `./tasks.ts` and `./projects.ts` (admin gate → Zod → RLS'd Supabase
 * client → `revalidatePath('/')`), plus a fifth step in between: build the frozen
 * `torrelume-kanban` `create` payload (`src/lib/contracts/hermes.ts`) and sign/POST it with
 * `postKanbanAction` (`src/lib/hermes/client.ts`) before touching the task row.
 *
 * On a 2xx the task is claimed locally (`assignee_id`, `assignee_type: 'ai'`,
 * `status: 'in_progress'`) and a `task_events` row records who did it. On a non-2xx, a timeout
 * or a missing/misconfigured Hermes secret, the task is left exactly as it was — docs/02 §6.1:
 * "Exit non-zero on failure … records `delegation_error` in `tasks.metadata` (task stays `todo`,
 * assignee kept)" — and the error is both recorded in `tasks.metadata.delegation_error` (the
 * shape `delegationErrorSchema` already documents) and appended as a `comment` event so it shows
 * up in the task's timeline next to every other note.
 *
 * The middle of `delegateTask` — payload, POST, claim, failure
 * bookkeeping — lives in `src/lib/hermes/delegate-core.ts` (ADR-0009), so `POST
 * /api/agent/tasks/:id/delegate` runs the identical code with the service-role client. What is left
 * here is the admin gate, the Zod hop, the two lookups and the Portuguese error envelope the UI
 * renders.
 *
 * `undelegateTask` is the inverse: `cancel` over the bridge (only when the task actually has a
 * Kanban `external_ref` — nothing to cancel remotely otherwise) then reset to `unassigned`/`todo`
 * locally regardless of whether the remote call succeeded, because an admin asking to undelegate
 * wants the local state cleared even if Hermes is unreachable.
 */
import { tr } from "@/i18n/agents";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { hermesKanbanCancelSchema } from "@/lib/contracts/hermes";
import { uuidSchema } from "@/lib/contracts/common";
import type { Tables } from "@/lib/db/types";
import { isTrustedCard, loadCardHistory } from "@/lib/hermes/card";
import { postKanbanAction } from "@/lib/hermes/client";
import { hermesFailurePhrase } from "@/lib/hermes/failure";
import {
  delegateToHermes,
  ingestCallbackUrl,
  recordDelegateEvent,
  type DelegateAgent,
} from "@/lib/hermes/delegate-core";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";
import type { ActionError, ActionErrorCode, ActionResult } from "./projects";
import { dbErrorMessage } from "@/lib/db/error-message";

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;
type TaskRow = Tables<"tasks">;

const CANVAS_PATH = "/";

/** docs/01 §3 — `task_events.actor`: 'admin' for anything done from the torrelume UI. */
const ADMIN_ACTOR = "admin";

const UNAUTHORIZED = tr("Admin session required.");

const fail = (code: ActionErrorCode, message: string, details?: unknown): ActionError =>
  details === undefined ? { code, message } : { code, message, details };

const failure = (code: ActionErrorCode, message: string, details?: unknown): ActionResult => ({
  ok: false,
  error: fail(code, message, details),
});

/** `{ fieldErrors }`, the same flattening `src/lib/auth/errors.ts` / `./tasks.ts` use for 422. */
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

const delegateTaskSchema = z.object({
  taskId: uuidSchema,
  agentId: uuidSchema,
  brief: z.string().max(20_000).optional(),
  /**
   * Repo override from the delegate selector. `undefined` = use `task.repo_id`;
   * `null` = force the board default workdir (torrelume repo).
   */
  repoId: uuidSchema.nullable().optional(),
});

export type DelegateTaskInput = z.input<typeof delegateTaskSchema>;

/* -------------------------------------------------------------------------- */
/* helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** The shared appender, pinned to the admin actor — see `src/lib/hermes/delegate-core.ts`. */
function recordEvent(
  supabase: SupabaseClient,
  taskId: string,
  type: string,
  payload: Record<string, unknown>,
): Promise<void> {
  return recordDelegateEvent(supabase, taskId, type, ADMIN_ACTOR, payload);
}

async function loadTask(
  supabase: SupabaseClient,
  taskId: string,
): Promise<{ ok: true; task: TaskRow } | { ok: false; error: ActionError }> {
  const { data, error } = await supabase
    .from("tasks")
    .select("*")
    .eq("id", taskId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };
  if (data === null) return { ok: false, error: fail("not_found", tr("Task not found.")) };
  return { ok: true, task: data };
}

async function loadAiAgent(
  supabase: SupabaseClient,
  agentId: string,
): Promise<{ ok: true; agent: DelegateAgent } | { ok: false; error: ActionError }> {
  const { data, error } = await supabase
    .from("agents")
    .select("id, name, slug, kind, hermes_profile")
    .eq("id", agentId)
    .maybeSingle();

  if (error !== null) return { ok: false, error: fail("internal_error", dbErrorMessage(error)) };
  if (data === null) return { ok: false, error: fail("not_found", tr("Assignee not found.")) };
  if (data.kind !== "ai") {
    return {
      ok: false,
      error: fail("validation_failed", tr("You can only delegate to an AI assignee.")),
    };
  }
  const profile = data.hermes_profile;
  if (profile === null || profile.trim().length === 0) {
    return {
      ok: false,
      error: fail("validation_failed", tr("AI assignee has no Hermes profile configured.")),
    };
  }
  return { ok: true, agent: { ...data, hermes_profile: profile } };
}

/** A `cancel` archives the card, so it needs the same proof as an `unblock` (`hermes/card.ts`). */
async function mayCancelCard(supabase: SupabaseClient, task: TaskRow): Promise<boolean> {
  if (task.external_ref === null || task.external_ref.length === 0) return false;
  try {
    return isTrustedCard(task, await loadCardHistory(supabase, task.id));
  } catch (error) {
    console.error(
      `torrelume delegate: ${error instanceof Error ? error.message : "card lookup failed"}`,
    );
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* actions                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Delegate a task to an AI agent: POST `torrelume-kanban` `create`, then on a 2xx claim the task
 * locally. On failure the task is left untouched apart from `metadata.delegation_error`.
 */
export async function delegateTask(input: DelegateTaskInput): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return failure("unauthorized", UNAUTHORIZED);

  const parsed = delegateTaskSchema.safeParse(input);
  if (!parsed.success) {
    return failure("validation_failed", tr("Invalid delegation."), flatten(parsed.error));
  }
  const { taskId, agentId, brief, repoId } = parsed.data;

  const supabase = await createClient();

  const taskResult = await loadTask(supabase, taskId);
  if (!taskResult.ok) return { ok: false, error: taskResult.error };
  const { task } = taskResult;

  const agentResult = await loadAiAgent(supabase, agentId);
  if (!agentResult.ok) return { ok: false, error: agentResult.error };
  const { agent } = agentResult;

  const outcome = await delegateToHermes(supabase, {
    task,
    agent,
    actor: ADMIN_ACTOR,
    brief,
    repoId,
  });

  if (!outcome.ok) {
    if (outcome.kind === "hermes") {
      // Hermes' own text ("hermes: HTTP 502", "… is not configured") is for the log;
      // the screen gets a pt-PT sentence chosen by the bridge's error code.
      console.error(`torrelume delegate: hermes ${outcome.code} — ${outcome.message}`);
      const retry = outcome.code === "unconfigured" ? "" : tr(" Try again shortly.");
      return failure(
        "internal_error",
        tr("Could not delegate: {code}.{retry}", {
          code: hermesFailurePhrase(outcome.code, outcome.status),
          retry,
        }),
        { code: outcome.code },
      );
    }
    if (outcome.kind === "internal") {
      // `internal` carries PostgREST's raw text (`delegate-core.ts`); log it, show pt-PT.
      return failure("internal_error", dbErrorMessage({ message: outcome.message }));
    }
    const code: ActionErrorCode = outcome.kind === "not_found" ? "not_found" : "validation_failed";
    return failure(code, outcome.message);
  }

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/**
 * Undo a delegation: `cancel` over the bridge when there is a Kanban task to cancel
 * (`external_ref` set), then always reset the task to `unassigned`/`todo` locally — an admin
 * asking to undelegate wants the local state cleared even if Hermes cannot be reached.
 */
export async function undelegateTask(taskId: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return failure("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(taskId);
  if (!parsedId.success) return failure("validation_failed", tr("Invalid task."));

  const supabase = await createClient();

  const taskResult = await loadTask(supabase, parsedId.data);
  if (!taskResult.ok) return { ok: false, error: taskResult.error };
  const { task } = taskResult;

  if (await mayCancelCard(supabase, task)) {
    const payload = hermesKanbanCancelSchema.parse({
      action: "cancel",
      task_id: task.id,
      external_ref: task.external_ref,
      reason: "cancelled from torrelume",
      project: null,
      assignee_profile: null,
      callback: { ingest_url: ingestCallbackUrl() },
    });

    const result = await postKanbanAction(payload);
    if (!result.ok) {
      console.error(`torrelume delegate: hermes cancel ${result.code} — ${result.error}`);
      await recordEvent(supabase, task.id, "comment", {
        // Read on screen: the cause in pt-PT (the raw text goes to the log).
        note_md: tr("Warning: the Hermes cancel failed ({code}); task returned locally.", {
          code: hermesFailurePhrase(result.code, result.status),
        }),
        code: result.code,
      });
    }
  }

  const { data, error } = await supabase
    .from("tasks")
    .update({ assignee_id: null, assignee_type: "unassigned", status: "todo" })
    .eq("id", task.id)
    .select("id");

  if (error !== null) return failure("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return failure("not_found", tr("Task not found."));

  await recordEvent(supabase, task.id, "update", { undelegated: true });

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}
