"use client";

/**
 * Bulk actions for a multi-selection of tasks. Multi-select shipped for "partilhar
 * seleção" only; triage is repetitive single-row edits, so status/priority/delete now apply to the
 * whole checked set in one write. Delete is the soft-delete and offers its undo.
 *
 * Moved from `master-list/` to `tasks/` because the project panel's tray now selects
 * rows too and renders the very same bar: one component, one `bulkUpdateTasks` path, both
 * surfaces. The write is not optimistic here (the master list never was either); Realtime and
 * `revalidatePath` land the rows a beat later, the toasts cover the wait.
 */
import { tr } from "@/i18n/work";
import { useState, useTransition } from "react";

import { bulkDeleteTasks, bulkRestoreTasks, bulkUpdateTasks } from "@/actions/tasks";
import { useToast } from "@/components/shell/Toaster";
import {
  writableTaskStatusValues,
  type TaskPriority,
  type WritableTaskStatus,
} from "@/lib/contracts/common";
import { BUTTON_DANGER, cx, FIELD } from "@/components/ui";
import { safeAction } from "@/lib/safe-action";
import { PRIORITY_LABEL, STATUS_LABEL } from "@/lib/tasks/labels";

/** The kit's field and button: 36 px (44 under a finger), sentence case, sans. */
// `max-w-max`, not `w-auto`: the kit field is `w-full`, which a later `w-auto` does not beat.
const SELECT = cx(FIELD, "max-w-max");

const PRIORITIES = ["urgent", "high", "medium", "low"] as const;

/** What one bulk write may change — the `bulkUpdateTasks` patch, minus its zod envelope. */
export type BulkPatch = {
  readonly status?: WritableTaskStatus;
  readonly priority?: TaskPriority;
};

export type BulkApplyResult =
  { readonly ok: true } | { readonly ok: false; readonly error: { readonly message: string } };

/**
 * The project panel hands the bar its optimistic runner (`SlideOverPanel.run`), so a
 * bulk "Concluída" moves the rows into the closed section on the same tick; the master list has
 * no optimistic layer and keeps the direct Server Action path.
 */
export type BulkApply = (ids: readonly string[], patch: BulkPatch) => Promise<BulkApplyResult>;

export function BulkActions({
  ids,
  onDone,
  applyOverride,
}: {
  readonly ids: readonly string[];
  readonly onDone: () => void;
  readonly applyOverride?: BulkApply;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // Controlled so a failed apply can put the select back on its placeholder — with
  // `defaultValue` the chosen option stuck, and re-picking it fired no change event.
  const [statusValue, setStatusValue] = useState("");
  const [priorityValue, setPriorityValue] = useState("");
  const [, startTransition] = useTransition();

  if (ids.length === 0) return null;

  function apply(patch: BulkPatch, reset: () => void): void {
    setBusy(true);
    startTransition(async () => {
      const result = applyOverride
        ? await applyOverride([...ids], patch)
        : await safeAction(() => bulkUpdateTasks([...ids], patch));
      setBusy(false);
      reset();
      if (!result.ok) {
        // The selection survives a failure so the batch can be retried.
        toast.error(result.error.message);
        return;
      }
      toast.success(tr("Tasks updated."));
      onDone();
    });
  }

  function remove(): void {
    setBusy(true);
    startTransition(async () => {
      const result = await safeAction(() => bulkDeleteTasks([...ids]));
      setBusy(false);
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      toast.success(tr("Tasks deleted."), {
        label: tr("Undo"),
        onClick: () => {
          // A failed undo must not be silent: the toast is the only feedback this path has.
          void safeAction(() => bulkRestoreTasks(result.ids)).then((restore) => {
            if (!restore.ok) toast.error(restore.error.message);
          });
        },
      });
      onDone();
    });
  }

  return (
    <span className="flex flex-wrap items-center gap-2" data-testid="bulk-actions">
      <select
        aria-label={tr("Change status")}
        className={SELECT}
        value={statusValue}
        disabled={busy}
        onChange={(event) => {
          const value = event.target.value;
          if (value === "") return;
          setStatusValue(value);
          apply({ status: value as WritableTaskStatus }, () => setStatusValue(""));
        }}
      >
        <option value="" disabled>
          {tr("Status…")}
        </option>
        {writableTaskStatusValues.map((status) => (
          <option key={status} value={status}>
            {STATUS_LABEL[status]}
          </option>
        ))}
      </select>

      <select
        aria-label={tr("Change priority")}
        className={SELECT}
        value={priorityValue}
        disabled={busy}
        onChange={(event) => {
          const value = event.target.value;
          if (value === "") return;
          setPriorityValue(value);
          apply({ priority: value as (typeof PRIORITIES)[number] }, () => setPriorityValue(""));
        }}
      >
        <option value="" disabled>
          {tr("Priority…")}
        </option>
        {PRIORITIES.map((priority) => (
          <option key={priority} value={priority}>
            {PRIORITY_LABEL[priority]}
          </option>
        ))}
      </select>

      {/* The one destructive action in the bar keeps the kit's danger style (it had lost
          its terracotta to a plain button beside the neutral selects). */}
      <button type="button" className={BUTTON_DANGER} disabled={busy} onClick={remove}>
        {tr("Delete")}
      </button>
    </span>
  );
}
