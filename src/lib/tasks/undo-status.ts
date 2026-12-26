import type { WritableTaskStatus } from "@/lib/contracts/common";

import type { TaskRow } from "./sort";

/**
 * Where "Undo" puts a task back after it was completed: the status it had. `inbox` is the app's own
 * status and cannot be written, so such a task (or one we know nothing about) reopens as "To do".
 */
export function undoStatus(previous: TaskRow["status"] | undefined): WritableTaskStatus {
  return previous === undefined || previous === "inbox" || previous === "done" ? "todo" : previous;
}
