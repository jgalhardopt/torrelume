"use server";

/**
 * The approvals inbox Server Actions.
 *
 * Before this, a pending `approvals` row could only be resolved from Atlas or the Agent API
 * (docs/09 fn4 admitted it), so the HITL loop dead-ended for whoever was looking at the browser.
 * These actions are the same decision the API makes (`decideApproval` in `src/lib/agent-api`),
 * run as the admin session instead of an API key:
 *
 *   1. `getAdminUser()` — the authoritative gate.
 *   2. Zod on the untrusted ids/decision.
 *   3. the cookie-backed client for the read; the write is the `decide_approval` RPC (ADR-0014)
 *      on the service client — one transaction for decision + unblock + audit event, so a failure
 *      between writes can no longer strand a blocked task behind a decided approval.
 *   4. the RPC's `decision = 'pending'` predicate is the compare-and-set: two simultaneous
 *      decisions cannot both win.
 *   5. `revalidatePath` so the inbox and the canvas reflect it.
 */
import { tr } from "@/i18n/work";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { bareApprovalIsClear } from "@/components/approvals/options";
import { uuidSchema } from "@/lib/contracts/common";
import { resumeHermesAfterDecision } from "@/lib/hermes/resume";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getAdminUser } from "@/lib/supabase/session";
import { dbErrorMessage } from "@/lib/db/error-message";

export type ApprovalPriority = "urgent" | "high" | "medium" | "low";

/** What deciding needs: the question, the agent's options and what it wrote to explain them. */
export interface ApprovalRequest {
  readonly id: string;
  readonly task_id: string;
  readonly question: string;
  readonly options: readonly string[];
  readonly created_at: string;
}

/** One pending approval, flattened with the task/project context the inbox shows. */
export interface OpenApproval extends ApprovalRequest {
  /** The request's context (markdown), kept as the description of its task. */
  readonly context_md: string;
  readonly task_title: string | null;
  readonly task_priority: ApprovalPriority | null;
  readonly task_deadline_at: string | null;
  readonly project_id: string | null;
  readonly project_name: string | null;
}

export type ApprovalsResult =
  | { readonly ok: true; readonly approvals: readonly OpenApproval[] }
  | { readonly ok: false; readonly error: ApprovalError };

export type TaskApprovalsResult =
  | { readonly ok: true; readonly approvals: readonly ApprovalRequest[] }
  | { readonly ok: false; readonly error: ApprovalError };

export type ApprovalError = { readonly code: ApprovalErrorCode; readonly message: string };

type ApprovalErrorCode =
  "unauthorized" | "validation_failed" | "not_found" | "conflict" | "internal_error";

const UNAUTHORIZED = tr("Admin session required.");

/** The decision values the UI may send (not `pending`). */
const decidedSchema = z.enum(["approved", "rejected", "answered"]);
export type DecidedValue = z.infer<typeof decidedSchema>;

const decideSchema = z.object({
  approvalId: uuidSchema,
  decision: decidedSchema,
  answer_md: z.string().trim().max(20_000).optional(),
});

export type DecideApprovalInput = z.input<typeof decideSchema>;

/** `approvals.options` is `jsonb`; only a flat array of short strings is meaningful in the UI. */
function readOptions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string").slice(0, 6);
}

const fail = (
  code: ApprovalErrorCode,
  message: string,
): { readonly ok: false; readonly error: ApprovalError } => ({
  ok: false,
  error: { code, message },
});

/**
 * The pending approvals of one task, or of the task an agent is blocked on: there the request sits
 * on a question of its own, a subtask. What the task panel and the triage drawer decide from.
 */
export async function listTaskApprovals(taskId: string): Promise<TaskApprovalsResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);
  if (!uuidSchema.safeParse(taskId).success) {
    return fail("validation_failed", tr("Approval not found."));
  }

  const supabase = await createClient();
  const { data: questions, error: tasksError } = await supabase
    .from("tasks")
    .select("id")
    .eq("parent_task_id", taskId)
    .is("deleted_at", null);
  if (tasksError !== null) return fail("internal_error", dbErrorMessage(tasksError));

  const { data, error } = await supabase
    .from("approvals")
    .select("id, task_id, question, options, created_at")
    .in("task_id", [taskId, ...(questions ?? []).map((task) => task.id)])
    .eq("decision", "pending")
    .order("created_at", { ascending: true });
  if (error !== null) return fail("internal_error", dbErrorMessage(error));

  return {
    ok: true,
    approvals: (data ?? []).map((row) => ({ ...row, options: readOptions(row.options) })),
  };
}

/**
 * Every `decision = 'pending'` approval, oldest first, joined in TypeScript with its task and
 * project. Three small reads rather than one deeply-nested PostgREST select: the types stay honest
 * and the row count is bounded by "pending approvals".
 */
export async function listOpenApprovals(): Promise<ApprovalsResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const supabase = await createClient();
  const { data: approvals, error } = await supabase
    .from("approvals")
    .select("id, task_id, question, options, created_at")
    .eq("decision", "pending")
    .order("created_at", { ascending: true });

  if (error !== null) return fail("internal_error", dbErrorMessage(error));

  const rows = approvals ?? [];
  if (rows.length === 0) return { ok: true, approvals: [] };

  const taskIds = [...new Set(rows.map((row) => row.task_id))];
  const { data: tasks, error: tasksError } = await supabase
    .from("tasks")
    .select("id, title, description_md, project_id, priority, deadline_at")
    .in("id", taskIds)
    .is("deleted_at", null);
  if (tasksError !== null) return fail("internal_error", dbErrorMessage(tasksError));

  const projectIds = [
    ...new Set(
      (tasks ?? []).map((task) => task.project_id).filter((id): id is string => id !== null),
    ),
  ];
  const { data: projects, error: projectsError } =
    projectIds.length === 0
      ? { data: [], error: null }
      : await supabase.from("projects").select("id, name").in("id", projectIds);
  if (projectsError !== null) return fail("internal_error", dbErrorMessage(projectsError));

  const taskById = new Map((tasks ?? []).map((task) => [task.id, task]));
  const projectById = new Map((projects ?? []).map((project) => [project.id, project]));

  const approvalsOut: OpenApproval[] = rows.map((row) => {
    const task = taskById.get(row.task_id);
    const project =
      task?.project_id === null || task?.project_id === undefined
        ? undefined
        : projectById.get(task.project_id);
    return {
      id: row.id,
      task_id: row.task_id,
      question: row.question,
      options: readOptions(row.options),
      created_at: row.created_at,
      context_md: task?.description_md ?? "",
      task_title: task?.title ?? null,
      task_priority: (task?.priority as ApprovalPriority | undefined) ?? null,
      task_deadline_at: task?.deadline_at ?? null,
      project_id: task?.project_id ?? null,
      project_name: project?.name ?? null,
    };
  });

  return { ok: true, approvals: approvalsOut };
}

/**
 * Decide one approval. `answer_md` is optional for approve/reject and required for `answered`.
 *
 * ADR-0014 — the decision runs as one `security definer` transaction (the
 * `decide_approval` RPC, migration 20260918000034): approve row, task unblock and audit event
 * together, so a failure between writes can no longer leave a decided approval on a still-blocked
 * task. The RPC is service_role-only, so this action (already gated by `getAdminUser()`) uses the
 * service client; the pre-read is only for friendly messages, the RPC's `decision = 'pending'`
 * predicate is what decides.
 */
export async function decideTaskApproval(
  input: DecideApprovalInput,
): Promise<{ ok: true } | { ok: false; error: ApprovalError }> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: { code: "unauthorized", message: UNAUTHORIZED } };

  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: { code: "validation_failed", message: tr("Invalid decision.") } };
  }
  const { approvalId, decision } = parsed.data;
  const answer = parsed.data.answer_md === "" ? undefined : parsed.data.answer_md;

  if (decision === "answered" && answer === undefined) {
    return { ok: false, error: { code: "validation_failed", message: tr("Write the answer.") } };
  }

  const supabase = createServiceClient();
  const { data: approval, error: lookupError } = await supabase
    .from("approvals")
    .select("id, task_id, decision, options")
    .eq("id", approvalId)
    .maybeSingle();

  if (lookupError !== null) {
    return { ok: false, error: { code: "internal_error", message: dbErrorMessage(lookupError) } };
  }
  if (approval === null) {
    return { ok: false, error: { code: "not_found", message: tr("Approval not found.") } };
  }
  if (approval.decision !== "pending") {
    return {
      ok: false,
      error: { code: "conflict", message: tr("This approval has already been decided.") },
    };
  }

  // "Approved" alone would resume the agent without the choice it asked for.
  if (
    decision === "approved" &&
    answer === undefined &&
    !bareApprovalIsClear(readOptions(approval.options))
  ) {
    return {
      ok: false,
      error: { code: "validation_failed", message: tr("Choose one of the options.") },
    };
  }

  const rpc = supabase as unknown as {
    rpc: (
      name: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { code?: string; message: string } | null }>;
  };
  const { data, error } = await rpc.rpc("decide_approval", {
    p_approval_id: approvalId,
    p_decision: decision,
    p_answer_md: answer ?? null,
    p_decided_via: "web",
    p_decided_at: new Date().toISOString(),
    p_actor: "admin",
    p_payload: {
      via: "ui",
      decision,
      has_answer: answer !== undefined,
    },
  });

  if (error !== null) {
    return { ok: false, error: { code: "internal_error", message: dbErrorMessage(error) } };
  }
  const result = data as { decided?: boolean };
  if (result?.decided !== true) {
    return {
      ok: false,
      error: { code: "conflict", message: tr("This approval has already been decided.") },
    };
  }

  // Resume the blocked Hermes kanban card with the owner's answer (docs/02 §6.1
  // `unblock`). Best-effort: the decision above is already committed; a failed
  // hand-off logs and the operator can bridge manually. Never throws.
  await resumeHermesAfterDecision({
    approvalTaskId: approval.task_id,
    decision,
    answer,
  });

  revalidatePath("/approvals");
  revalidatePath("/");
  return { ok: true };
}
