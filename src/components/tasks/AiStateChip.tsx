/**
 * The AI work state chip for one task (docs/03-DESIGN-SYSTEM.md §3–4).
 *
 * `project_stats.ai_working_count`/`hitl_count` drive the cloud-level ring (`cloud-style.ts`);
 * this is the per-task equivalent, shown next to the title in `TaskDetail` for
 * `assignee_type === 'ai'` tasks. `is_ai_blocker` wins outright — an agent waiting on a
 * human decision reads as blocked even if its `status` still says `in_progress`, matching
 * the same precedence `docs/03 §4`'s HITL badge and `urgencyScore` (`lib/tasks/sort.ts`)
 * already give it.
 *
 * A status, so it is a kit pill: the word and the tone come from
 * `statusMeta("agent", …)` (orange for queued, working and in review, Terracotta for blocked,
 * Teal for done, cancelled muted and struck through).
 */
import { tr } from "@/i18n/work";
import { cx, PILL_TONE } from "@/components/ui";
import { AGENT_WORK_STATE_LABEL, statusMeta, type AgentWorkState } from "@/lib/format";
import type { TaskRow } from "@/lib/tasks/sort";

export type AiState = AgentWorkState;

/** Derives the AI state from the fields `docs/01` gives every task. */
export function aiTaskState(task: Pick<TaskRow, "status" | "is_ai_blocker">): AiState {
  if (task.is_ai_blocker || task.status === "blocked") return "blocked";

  switch (task.status) {
    case "done":
      return "done";
    case "cancelled":
      return "cancelled";
    case "in_progress":
      return "working";
    case "review":
      return "review";
    case "inbox":
    case "todo":
    default:
      return "queued";
  }
}

export interface AiStateChipProps {
  task: Pick<TaskRow, "status" | "is_ai_blocker">;
  className?: string;
}

export function AiStateChip({ task, className }: AiStateChipProps) {
  const state = aiTaskState(task);
  const label = AGENT_WORK_STATE_LABEL[state];
  const meta = statusMeta("agent", state);

  return (
    <span
      role="status"
      aria-label={tr("Agent status: {label}", { label })}
      data-testid="ai-state-chip"
      data-state={state}
      className={cx(
        "inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full border px-2 text-xs font-medium whitespace-nowrap",
        PILL_TONE[meta.tone],
        meta.struck && "line-through decoration-1",
        className,
      )}
    >
      {state === "working" ? (
        <span
          aria-hidden
          data-testid="ai-state-chip-pulse"
          className="bg-orange inline-block size-1.5 animate-pulse rounded-full motion-reduce:animate-none"
        />
      ) : null}
      {label}
    </span>
  );
}
