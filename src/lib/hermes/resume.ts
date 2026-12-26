/**
 * The missing half of the HITL loop: when the owner decides an approval, the
 * decision also resumes the blocked Hermes kanban card (docs/02 §6.1 `unblock`).
 *
 * Best-effort by design: the decision is already committed (ADR-0014 `decide_approval`
 * RPC) by the time this runs, so a failed hand-off must never fail the action that
 * decided — it logs and moves on; the operator can bridge manually
 * (docs/07 §16: comment + `hermes kanban --board torrelume unblock`).
 */
import { tr } from "@/i18n/agents";
import "server-only";

import { hermesKanbanUnblockSchema } from "@/lib/contracts/hermes";
import { isTrustedCard, loadCardHistory, type CardHistory } from "@/lib/hermes/card";
import { postKanbanAction, type PostKanbanResult } from "@/lib/hermes/client";
import { ingestCallbackUrl } from "@/lib/hermes/delegate-core";
import { log } from "@/lib/log";
import { createServiceClient } from "@/lib/supabase/service";

export type ApprovalDecisionValue = "approved" | "rejected" | "answered";

export interface ResumeInput {
  /** the HITL question task — `approvals.task_id` */
  approvalTaskId: string;
  decision: ApprovalDecisionValue;
  answer?: string;
}

interface TaskRefRow {
  id: string;
  external_ref: string | null;
  parent_task_id: string | null;
  assignee_id: string | null;
}

export interface ResumeDeps {
  getTask: (id: string) => Promise<TaskRefRow | null>;
  /** Who put the card id on the task; may throw, which resumes nothing. */
  getCardHistory: (taskId: string) => Promise<CardHistory>;
  post: (payload: unknown) => Promise<PostKanbanResult>;
}

export const DEFAULT_APPROVED_TEXT = tr("Approved.");
export const DEFAULT_REJECTED_TEXT = tr("Rejected.");

/** The `answer_md` the bridge comments onto the kanban card before unblocking it. */
export function approvalAnswer(
  decision: ApprovalDecisionValue,
  answer: string | undefined,
): string {
  if (decision === "rejected") {
    return answer ? tr("Rejected. {answer}", { answer }) : DEFAULT_REJECTED_TEXT;
  }
  return answer ?? DEFAULT_APPROVED_TEXT;
}

async function defaultGetTask(id: string): Promise<TaskRefRow | null> {
  const client = createServiceClient();
  const { data, error } = await client
    .from("tasks")
    .select("id, external_ref, parent_task_id, assignee_id")
    .eq("id", id)
    .maybeSingle();
  if (error !== null) {
    log("warn", "hermes-resume", { event: "lookup_failed", task_id: id, error: error.message });
    return null;
  }
  return (data as TaskRefRow | undefined) ?? null;
}

/**
 * Resolves the kanban card the decision resumes and POSTs the `unblock` (docs/02 §6.1). It is the
 * card of the blocked task, which the `approval.request` insert links as the question task's
 * `parent_task_id` (`src/lib/ingest/service.ts`); a question without one stands for itself. A ref
 * written on the question next to a parent is ignored, and the card is used only when the task may
 * speak for it (`./card.ts`).
 */
export async function resumeHermesAfterDecision(
  input: ResumeInput,
  deps?: Partial<ResumeDeps>,
): Promise<{ resumed: boolean; skipped?: "no_task" | "no_ref" | "untrusted_ref" }> {
  const getTask = deps?.getTask ?? defaultGetTask;
  const getCardHistory =
    deps?.getCardHistory ?? ((id: string) => loadCardHistory(createServiceClient(), id));
  const post = deps?.post ?? ((payload: unknown) => postKanbanAction(payload as never));

  const questionTask = await getTask(input.approvalTaskId);
  if (questionTask === null) return { resumed: false, skipped: "no_task" };

  const blocked =
    questionTask.parent_task_id === null
      ? questionTask
      : await getTask(questionTask.parent_task_id);
  const externalRef = blocked?.external_ref;
  if (!blocked || !externalRef) return { resumed: false, skipped: "no_ref" };

  let trusted: boolean;
  try {
    trusted = isTrustedCard(blocked, await getCardHistory(blocked.id));
  } catch (error) {
    log("error", "hermes-resume", {
      approval_task_id: input.approvalTaskId,
      external_ref: externalRef,
      error: error instanceof Error ? error.message : "unknown",
    });
    return { resumed: false };
  }
  if (!trusted) {
    log("warn", "hermes-resume", {
      approval_task_id: input.approvalTaskId,
      external_ref: externalRef,
      skipped: "untrusted_ref",
    });
    return { resumed: false, skipped: "untrusted_ref" };
  }

  let payload;
  try {
    payload = hermesKanbanUnblockSchema.parse({
      action: "unblock",
      task_id: blocked.id,
      external_ref: externalRef,
      answer_md: approvalAnswer(input.decision, input.answer),
      callback: { ingest_url: ingestCallbackUrl() },
    });
  } catch (error) {
    log("error", "hermes-resume", {
      approval_task_id: input.approvalTaskId,
      external_ref: externalRef,
      error: `invalid payload: ${error instanceof Error ? error.message : "unknown"}`,
    });
    return { resumed: false };
  }

  const result = await post(payload);
  if (!result.ok) {
    log("error", "hermes-resume", {
      approval_task_id: input.approvalTaskId,
      external_ref: externalRef,
      code: result.code,
      error: result.error,
    });
    return { resumed: false };
  }

  log("info", "hermes-resume", {
    approval_task_id: input.approvalTaskId,
    external_ref: externalRef,
    status: result.status,
  });
  return { resumed: true };
}
