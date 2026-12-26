"use client";

/**
 * Tick a task done without opening it. The same checkbox sits on master-list
 * rows, project-panel rows (`TaskItem`), subtasks and inbox rows,
 * so the component lives in `tasks/` and takes a `testId` per surface.
 *
 * The completion control is **round and trails the row**; the square checkbox that
 * **leads** a row is always multi-select. The circle is painted by
 * `.torrelume-complete-toggle` in `globals.css` on a real `<input type="checkbox">`, so the shape
 * reads before the position does and role/state/keyboard stay native.
 *
 * `done` ⇄ `todo`. It stops the click/keydown from bubbling to the row, which would otherwise
 * open the task on the same tick. Marking done fires a Teal toast whose "Anular" action reopens
 * the task — the one-click recovery for a mis-tick, the same undo pattern as for
 * deletes.
 */
import { tr } from "@/i18n/work";
import { useState, useTransition } from "react";

import { setTaskStatus } from "@/actions/tasks";
import { useToast } from "@/components/shell/Toaster";
import { safeAction } from "@/lib/safe-action";
import { undoStatus } from "@/lib/tasks/undo-status";
import type { TaskRow } from "@/lib/tasks/sort";

export type CompleteToggleProps = {
  readonly task: TaskRow;
  readonly testId?: string;
  /**
   * When set, the caller owns the write (the project panel's optimistic layer paints
   * the new status instantly); the internal `setTaskStatus` call and the undo toast are skipped.
   * Without it the toggle writes itself and confirms with an "Undo" toast, which is what the
   * master list (where the row disappears on done) needs.
   */
  readonly onToggle?: () => void;
};

export function CompleteToggle({
  task,
  testId = "master-list-complete",
  onToggle,
}: CompleteToggleProps) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [, startTransition] = useTransition();

  const done = task.status === "done";

  function toggle(): void {
    if (onToggle !== undefined) {
      onToggle();
      return;
    }
    // Read before the write: "Undo" puts the task back where it was, not always in "To do".
    const previous = undoStatus(task.status);
    setBusy(true);
    startTransition(async () => {
      const result = await safeAction(() => setTaskStatus(task.id, done ? "todo" : "done"));
      setBusy(false);
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      if (done) {
        toast.success(tr("Task reopened."));
        return;
      }
      toast.success(tr("Task done."), {
        label: tr("Undo"),
        onClick: () => {
          void safeAction(() => setTaskStatus(task.id, previous)).then((undo) => {
            if (!undo.ok) toast.error(undo.error.message);
          });
        },
      });
    });
  }

  return (
    <span
      // `touch-hit`: a 44 px target under a finger, same painted circle.
      className="touch-hit inline-flex shrink-0 items-center"
      // The row is itself a click/Enter target that opens the task; the toggle must not.
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <input
        type="checkbox"
        className="torrelume-complete-toggle"
        checked={done}
        disabled={busy}
        data-testid={testId}
        aria-label={
          done
            ? tr("Reopen {title}", { title: task.title })
            : tr("Complete {title}", { title: task.title })
        }
        title={done ? tr("Reopen task") : tr("Complete task")}
        onChange={toggle}
      />
    </span>
  );
}
