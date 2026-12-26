import type { TaskRow } from "@/lib/tasks/sort";

/**
 * The name of a task's assignee from the agent list ("Hermes Dev"), the way the master
 * list resolves it, or `null` when the task names no agent the list knows.
 */
export function assigneeName(
  agents: readonly { readonly id: string; readonly name: string }[],
  task: Pick<TaskRow, "assignee_id">,
): string | null {
  if (task.assignee_id === null) return null;
  return agents.find((agent) => agent.id === task.assignee_id)?.name ?? null;
}
