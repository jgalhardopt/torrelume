"use client";

import { tr } from "@/i18n/work";
import { cx, StatusPill } from "@/components/ui";
import { isOptimisticTaskId } from "@/lib/tasks/optimistic";
import type { TaskRow } from "@/lib/tasks/sort";
import { STATUS_LABEL } from "@/lib/tasks/labels";
import { AssigneeChip } from "./AssigneeChip";
import { CompleteToggle } from "./CompleteToggle";
import { CreatorChip } from "./CreatorChip";
import { DeadlineBar } from "./DeadlineBar";
import { ROW_BOX_HIT } from "./hit-area";
import { HitlBadge } from "./HitlBadge";
import { PriorityDot } from "./PriorityDot";

export interface TaskItemProps {
  task: TaskRow;
  variant?: "compact" | "full";
  /**
   * `card` (default) draws the row as its own bordered card, for a list that
   * stands on a page by itself (the inbox drawer, the dev gallery). `row` draws a flat row with
   * no border, for a list that already sits inside a panel (the project panel, subtasks), so the
   * panel is the one level of card and the rows are rows.
   */
  surface?: "card" | "row";
  onSelect?: (task: TaskRow) => void;
  now?: Date;
  className?: string;
  /** How many subtasks hang off this row (`TaskList` already computes them). */
  subtaskCount?: number;
  /** How many of those are `done`. Ignored unless `subtaskCount` is greater than zero. */
  subtaskDone?: number;
  /**
   * Render the round **completion** checkbox at the end of the row (project panel,
   * subtasks, inbox). Opt-in: `TaskItem` is also used as a static card (dev gallery, guest rows)
   * where the toggle would be noise or a duplicate.
   */
  completeToggle?: boolean;
  /** Handed to the toggle so an optimistic caller can own the write. */
  onToggleComplete?: () => void;
  /**
   * Render the square **multi-select** checkbox at the start of the row (project
   * panel tray). The shapes are fixed: square leads and means selection, round trails and
   * means completion — the two can never be confused, wherever they sit.
   */
  selectable?: boolean;
  /** Keeps the checkbox's place on a row that has none, in a list where others do. */
  selectSlot?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  /**
   * Show who created the task ("from the owner", "from builder-1", "from Atlas"). Opt-in: the
   * admin lists (project panel, inbox) turn it on; a guest page never names agents.
   */
  showCreator?: boolean;
  /**
   * The status every row of this list has by definition (the inbox drawer lists inbox
   * work): a row in that status leaves its pill out instead of repeating the list's own title on
   * every line. A row in any other status still shows its pill.
   */
  contextStatus?: TaskRow["status"];
  /**
   * The assignee's name ("Hermes Dev"), as the master list shows it. Without it the row
   * can only say the kind ("para Agente").
   */
  assigneeName?: string | null;
}

/**
 * docs/03-DESIGN-SYSTEM.md §4 — row: pulse dot (priority), title, subtask count, HITL badge,
 * creator, assignee, deadline, status. §2's "urgent / HITL" pulse row means an is_ai_blocker
 * task always shows the urgent glow regardless of its own priority field, computed here so
 * PriorityDot itself stays a pure priority→style mapping.
 *
 * Layout: three fixed slots and one flowing one. The square select box, the priority
 * dot and the round complete toggle are fixed columns, so the toggle always trails line 1. The
 * middle slot is a wrapping flex line: the title takes at least 12rem and every spare pixel; the
 * metadata is a group of its own on the line under the title (always, so every row of a
 * list has the same rhythm), and when it is too narrow for one line, the deadline and the
 * status go onto separate lines — they can wrap, never overlap ("atrasada 1305hA FAZER" was a
 * fixed 80 px slot the label ran out of).
 *
 * Titles wrap, never truncate (`wrap-anywhere` also breaks a pasted URL). Nothing empty
 * is rendered: no assignee → no text, no deadline → no bar, no subtasks → no count.
 * Creator and assignee are plain text, the status is the only pill (ADR-0022 D4).
 */
export function TaskItem({
  task,
  variant = "full",
  surface = "card",
  onSelect,
  now,
  className,
  subtaskCount,
  subtaskDone = 0,
  completeToggle = false,
  onToggleComplete,
  selectable = false,
  selectSlot = false,
  selected = false,
  onToggleSelect,
  showCreator = false,
  contextStatus,
  assigneeName = null,
}: TaskItemProps) {
  const effectivePriority = task.is_ai_blocker ? "urgent" : task.priority;
  const interactive = Boolean(onSelect);
  const isCompact = variant === "compact";
  const metaSize = isCompact ? "xs" : "data";

  const hasAssignee = task.assignee_type !== "unassigned";
  const hasDeadline = task.deadline_at !== null;
  const hasSubtasks = subtaskCount !== undefined && subtaskCount > 0;
  const subtaskLabel = tr("{subtaskDone} of {value} subtasks done", {
    subtaskDone,
    value: subtaskCount ?? 0,
  });
  const allSubtasksDone = hasSubtasks && subtaskDone >= (subtaskCount ?? 0);

  function handleClick() {
    onSelect?.(task);
  }

  return (
    <div
      // The row is a plain container, not a `role="button"`: a button that flattens
      // its children hid the status/priority/assignee from screen readers and violated the
      // "no interactive controls inside a button" rule once the complete checkbox arrived.
      // The title is the interactive control; a click anywhere on the row still opens it.
      onClick={interactive ? handleClick : undefined}
      data-variant={variant}
      data-surface={surface}
      data-status={task.status}
      // A draft row (create still in flight, temp id) is not writable
      // yet; the marker lets tests and readers tell it from a row the server already knows.
      data-optimistic={isOptimisticTaskId(task.id) ? "1" : undefined}
      data-testid="task-item"
      className={cx(
        "flex items-center gap-3",
        surface === "card" ? "border-border bg-bg-elev/60 rounded-panel border" : "rounded-control",
        isCompact ? "px-2.5 py-1.5" : surface === "card" ? "px-4 py-3" : "px-2 py-2.5",
        interactive && "cursor-pointer",
        interactive && surface === "row" && "hover:bg-surface",
        className,
      )}
    >
      {selectable ? (
        // The square multi-select checkbox leads the row; the round completion
        // checkbox trails it (owner rule: square = selection, round = completion). `ROW_BOX_HIT`
        // grows the target to 32 px with a mouse and 44 px under a finger without moving the
        // layout, and a click never opens the task.
        <label
          className={cx("inline-flex shrink-0 cursor-pointer items-center", ROW_BOX_HIT)}
          title={tr("Select for bulk actions")}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <input
            type="checkbox"
            checked={selected}
            onChange={() => onToggleSelect?.()}
            aria-label={tr("Select {title}", { title: task.title })}
            data-testid="task-item-select"
            className="accent-teal size-4 cursor-pointer"
          />
        </label>
      ) : selectSlot ? (
        <span aria-hidden="true" className="size-4 shrink-0" />
      ) : null}

      <PriorityDot priority={effectivePriority} />

      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        {interactive ? (
          <button
            type="button"
            aria-label={tr("Task: {title} — {value}", {
              title: task.title,
              value: STATUS_LABEL[task.status],
            })}
            onClick={(event) => {
              // The row's own click already opens; the button must not fire twice.
              event.stopPropagation();
              onSelect?.(task);
            }}
            className={cx(
              "text-text min-w-0 grow basis-48 rounded-[2px] text-left font-medium wrap-anywhere outline-none",
              "focus-visible:ring-teal focus-visible:ring-2",
              isCompact ? "text-data" : "text-sm",
            )}
          >
            {task.title}
          </button>
        ) : (
          <span
            className={cx(
              "text-text min-w-0 grow basis-48 font-medium wrap-anywhere",
              isCompact ? "text-data" : "text-sm",
            )}
          >
            {task.title}
          </span>
        )}

        {/* "2/3": how much of this row's own tree is closed, without expanding it.
            Plain figures (docs/03 §4), Teal once every subtask is done. */}
        {hasSubtasks || task.is_ai_blocker ? (
          <span className="flex shrink-0 items-center gap-2">
            {hasSubtasks ? (
              <span
                data-testid="task-subtasks"
                title={subtaskLabel}
                className={cx(
                  "text-xs tabular-nums",
                  allSubtasksDone ? "text-teal" : "text-text-muted",
                )}
              >
                <span aria-hidden="true">
                  {subtaskDone}/{subtaskCount}
                </span>
                <span className="sr-only">{subtaskLabel}</span>
              </span>
            ) : null}
            {task.is_ai_blocker ? <HitlBadge /> : null}
          </span>
        ) : null}

        {/* One rhythm: the metadata always takes the line under the title (`basis-full`).
            It used to sit beside a short title when it fit and under a long one, so one list
            mixed two layouts. */}
        <div
          data-testid="task-item-meta"
          className="flex max-w-full min-w-0 basis-full flex-wrap items-center gap-x-3 gap-y-1"
        >
          {showCreator ? <CreatorChip task={task} size={metaSize} /> : null}

          {hasAssignee ? (
            <AssigneeChip assigneeType={task.assignee_type} name={assigneeName} size={metaSize} />
          ) : null}

          {hasDeadline ? (
            <DeadlineBar
              createdAt={task.created_at}
              deadlineAt={task.deadline_at}
              status={task.status}
              completedAt={task.completed_at}
              now={now}
              className={cx("shrink-0", isCompact ? "w-28" : "w-40")}
            />
          ) : null}

          {task.status === contextStatus ? null : <StatusPill kind="task" status={task.status} />}
        </div>
      </div>

      {completeToggle ? (
        // The label is the circle's hit area (32 px with a mouse, 44 px under a finger),
        // as in the master list; the toggle's own span stopped a click on its padding from
        // opening the task but did not tick anything.
        <label
          className={cx("inline-flex shrink-0 cursor-pointer items-center", ROW_BOX_HIT)}
          onClick={(event) => event.stopPropagation()}
        >
          <CompleteToggle task={task} testId="task-item-complete" onToggle={onToggleComplete} />
        </label>
      ) : null}
    </div>
  );
}
