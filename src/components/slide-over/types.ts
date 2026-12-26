/**
 * Shared shapes for the slide-over. Kept in their own module so the panel, the list,
 * the detail pane and the form can be tested in isolation without importing each other.
 */
import type { UpdateTaskInput } from "@/actions/tasks";
import type { BulkApply } from "@/components/tasks/BulkActions";
import type { WritableTaskStatus } from "@/lib/contracts/common";
import type { Tables } from "@/lib/db/types";
import type { TaskRow } from "@/lib/tasks/sort";

/** What the assignee select needs from an `agents` row (docs/01 §3). */
export type AgentOption = Pick<Tables<"agents">, "id" | "name" | "slug" | "kind">;

/** The editable half of a task, as the form hands it back. */
export type TaskFormValues = {
  readonly title: string;
  readonly description_md: string;
  readonly priority: TaskRow["priority"];
  /** ISO-8601 with offset, or `null` for "no deadline". */
  readonly deadline_at: string | null;
  readonly assignee_id: string | null;
  readonly is_ai_blocker: boolean;
  /** The pinned GitHub repo, or `null` for the board default workdir. */
  readonly repo_id?: string | null;
};

/**
 * The mutations the list and the detail pane can trigger. The panel owns the optimistic state
 * and the error reporting, so everything below it is a plain callback.
 */
export type TaskActions = {
  readonly update: (id: string, patch: UpdateTaskInput) => void;
  readonly setStatus: (id: string, status: WritableTaskStatus) => void;
  readonly remove: (id: string) => void;
  readonly addSubtask: (parentId: string, values: TaskFormValues) => void;
  /**
   * The optimistic runner for the tray's bulk bar (`BulkActions.applyOverride`).
   * Optional: without it the bar writes straight through the Server Action, which is the
   * master-list behaviour and what every test stub gets by default.
   */
  readonly bulkApply?: BulkApply;
};
