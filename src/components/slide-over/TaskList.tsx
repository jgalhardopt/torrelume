"use client";

/**
 * The project's tasks, sorted by absolute urgency (`sortByAbsoluteUrgency`, which is
 * the same HITL > priority > deadline > created_at order docs/03 §4 asks for in the slide-over).
 *
 * Only root tasks are listed; subtasks hang off their parent inside `TaskDetail`, so a subtask
 * never appears twice. Clicking a row expands its detail in place (the second "pane" of the
 * slide-over) and writes `?task=<id>`, which makes the row deep-linkable.
 *
 * The tray is split in two: the work still pending completion, and a **"Concluídas"**
 * section that starts collapsed so closed work leaves the eye's way (it used to sit inline,
 * and an urgent-but-done task even sorted to the top). A `?task=` deep link that points into
 * the closed group auto-expands it, so shared links and the palette keep working.
 *
 * The sort select is a per-panel viewing preference (state, not URL): the
 * contract default stays absolute urgency; the other modes come from `sortTasks`. The same
 * order applies to the closed section and to each parent's subtask bucket.
 *
 * Every root row (pending and closed) carries a trailing multi-select checkbox; a
 * checked set raises the same `BulkActions` bar the master list uses, so status,
 * priority and soft-delete apply to the whole selection in one write. "limpar" and a successful
 * apply drop the selection; a failed one keeps it so the batch can be retried.
 *
 * One list for the owner and the agents (ADR-0021 D6): every row says who created it
 * ("from the owner", "from builder-1", "from Atlas"), and a per-panel filter shows "All" (default), "Only mine"
 * or `Só agentes`. The filter narrows the roots — a root stays when it, or one of its subtasks,
 * matches, so an agent's subtask under the owner's task is never orphaned — and never changes the sort.
 *
 * Rows are rows, not cards: the panel is the one card, the rows sit on it
 * divided by a rule. An open task is the one container: its row and its detail share a single
 * Teal-edged box, and everything inside the detail (result, subtasks, attachments) is a section of
 * it. The filters are the kit's `Chip`s (selected filled with a check), the empty states say what
 * will appear and how to add the first one.
 */
import { tr } from "@/i18n/work";
import { useViewer } from "@/components/people/viewer-context";
import { mayChangeTask } from "@/lib/people/viewer";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { BulkActions, TaskItem } from "@/components/tasks";
import { assigneeName } from "@/components/tasks/assignee-name";
import { BUTTON_QUIET, Chip, cx, EmptyState, FIELD } from "@/components/ui";
import {
  CREATOR_FILTERS,
  CREATOR_FILTER_LABEL,
  matchesCreatorFilter,
  type CreatorFilter,
} from "@/lib/tasks/creator";
import {
  parseTaskSortMode,
  SORT_MODES,
  SORT_MODE_LABEL,
  sortTasks,
  type TaskRow,
  type TaskSortMode,
} from "@/lib/tasks/sort";
import { TaskDetail } from "./TaskDetail";
import type { AgentOption, TaskActions } from "./types";

const EMPTY_SELECTION: ReadonlySet<string> = new Set<string>();

/**
 * Statuses that count as "out of the pending tray". `cancelled` joins `done` because a
 * cancelled task is not work awaiting completion either; both leave for the archive after
 * 7 days (ADR-0008 §5).
 */
const CLOSED_STATUSES: ReadonlySet<TaskRow["status"]> = new Set(["done", "cancelled"]);

export interface TaskListProps {
  tasks: readonly TaskRow[];
  agents: readonly AgentOption[];
  actions: TaskActions;
  selectedTaskId: string | null;
  onSelectTask: (taskId: string | null) => void;
  /** The tasks whose own write is in flight; only those rows freeze. */
  busyTaskIds?: ReadonlySet<string>;
  /** The action an empty project offers (the panel's "Adicionar tarefas"). */
  emptyAction?: ReactNode;
  /** Whether the reader may add tasks here: the empty list then says how. */
  mayAdd?: boolean;
}

export function TaskList({
  tasks,
  agents,
  actions,
  selectedTaskId,
  onSelectTask,
  busyTaskIds,
  emptyAction,
  mayAdd = true,
}: TaskListProps) {
  const viewer = useViewer();
  const me = viewer.role === "member" ? viewer.id : null;
  const readOnly = !tasks.some((task) => mayChangeTask(viewer, task));
  const [sortMode, setSortMode] = useState<TaskSortMode>("urgency");
  const [showClosed, setShowClosed] = useState(false);
  const [creatorFilter, setCreatorFilter] = useState<CreatorFilter>("all");

  /**
   * The whole grouping is memoised: every realtime snapshot and optimistic patch used
   * to re-sort every root and every children bucket, which on a project with hundreds of tasks
   * ran on every live update. `childrenOf` only ever reads, so the map is built after sorting
   * each bucket (O(n) grouping instead of O(n²)).
   */
  const { live, childrenByParent, openRoots, closedRoots } = useMemo(() => {
    // Archived tasks never reach here: `selectTasks` in `src/lib/data/loaders.ts` adds
    // `archived_at is null` to every read the snapshot is built from. The predicate is repeated
    // anyway because the panel also renders optimistic rows the loader never saw, and an archived
    // task in the project list would offer edits on work whose files are already gone.
    const liveTasks = tasks.filter((task) => task.archived_at === null);

    const byParent = new Map<string, TaskRow[]>();
    for (const task of liveTasks) {
      if (task.parent_task_id === null) continue;
      const siblings = byParent.get(task.parent_task_id);
      if (siblings === undefined) byParent.set(task.parent_task_id, [task]);
      else siblings.push(task);
    }
    for (const [parentId, siblings] of byParent) {
      byParent.set(parentId, sortTasks(siblings, sortMode));
    }

    // "Só meus / Só agentes": a root matches by itself or through one of its subtasks.
    const roots = liveTasks.filter(
      (task) =>
        task.parent_task_id === null &&
        (creatorFilter === "all" ||
          matchesCreatorFilter(task, creatorFilter, me) ||
          (byParent.get(task.id) ?? []).some((child) =>
            matchesCreatorFilter(child, creatorFilter, me),
          )),
    );
    return {
      live: liveTasks,
      childrenByParent: byParent,
      openRoots: sortTasks(
        roots.filter((task) => !CLOSED_STATUSES.has(task.status)),
        sortMode,
      ),
      closedRoots: sortTasks(
        roots.filter((task) => CLOSED_STATUSES.has(task.status)),
        sortMode,
      ),
    };
  }, [tasks, sortMode, creatorFilter, me]);

  const childrenOf = (parentId: string): TaskRow[] => childrenByParent.get(parentId) ?? [];

  /* ------------------------------------------------------------- selection */

  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(EMPTY_SELECTION);

  const allRootIds = useMemo(() => {
    const ids = new Set<string>();
    for (const task of openRoots) ids.add(task.id);
    for (const task of closedRoots) ids.add(task.id);
    return ids;
  }, [openRoots, closedRoots]);

  // A task that left the panel (deleted, archived, moved to another project) must not stay
  // selected — the same prune the master list runs, same render-phase pattern.
  const selected = useMemo(() => {
    if (selectedIds.size === 0) return selectedIds;
    let pruned = false;
    const next = new Set<string>();
    for (const id of selectedIds) {
      if (allRootIds.has(id)) next.add(id);
      else pruned = true;
    }
    return pruned ? next : selectedIds;
  }, [selectedIds, allRootIds]);
  if (selected !== selectedIds) setSelectedIds(selected);

  const toggleSelect = useCallback((taskId: string): void => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (!next.delete(taskId)) next.add(taskId);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelectedIds(EMPTY_SELECTION), []);

  const changeable = useMemo(
    () => openRoots.filter((task) => mayChangeTask(viewer, task)),
    [openRoots, viewer],
  );
  const allPendingSelected =
    changeable.length > 0 && changeable.every((task) => selected.has(task.id));

  const toggleSelectAllPending = useCallback((): void => {
    setSelectedIds((current) => {
      const everyPending =
        changeable.length > 0 && changeable.every((task) => current.has(task.id));
      const next = new Set(current);
      for (const task of changeable) {
        if (everyPending) next.delete(task.id);
        else next.add(task.id);
      }
      return next;
    });
  }, [changeable]);

  // The master list deep-links any task as `?project=&task=`, subtasks included.
  // A subtask has no root row of its own, so without this the panel opened with nothing
  // selected and the subtask's detail (result, attachments) was unreachable.
  const selectedChild =
    selectedTaskId === null
      ? null
      : (live.find((task) => task.id === selectedTaskId && task.parent_task_id !== null) ?? null);

  /**
   * A deep link (`?task=`, palette, Telegram fallback) that points at a closed root,
   * or at a subtask hanging off one, must not land on a collapsed section: the panel would open
   * with the requested detail invisible. The expansion fires once *per selection that needs
   * it* (tracked in `expandedForRef`, set during render — no effect, no cascade), so the reader
   * can collapse the section again while the task stays selected, and it only re-opens when a
   * different closed task is selected.
   */
  const selectionNeedsClosed =
    selectedTaskId !== null &&
    closedRoots.some(
      (task) => task.id === selectedTaskId || task.id === selectedChild?.parent_task_id,
    );

  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  if (selectionNeedsClosed && expandedFor !== selectedTaskId) {
    // Conditional render-phase setState (the pattern `MasterList` uses for `liveSelected`):
    // the section renders open on the very first paint of the deep link, and the guard value
    // makes the re-render terminate.
    setExpandedFor(selectedTaskId);
    setShowClosed(true);
  }
  if (!selectionNeedsClosed && expandedFor !== null) {
    setExpandedFor(null);
  }

  if (openRoots.length === 0 && closedRoots.length === 0 && creatorFilter === "all") {
    return (
      <EmptyState
        data-testid="task-list-empty"
        title={tr("No tasks in this project yet")}
        description={
          !mayAdd
            ? undefined
            : tr(
                "Tasks you create here, or that an agent opens, show up in this list. Add one or several at once, one per line.",
              )
        }
        action={emptyAction}
      />
    );
  }

  /**
   * One root row plus, when selected, its detail and its selected subtask's detail — all inside
   * one container, so an open task is one box and never a card stacked on a card.
   */
  const renderRoot = (task: TaskRow) => {
    const isSelected = task.id === selectedTaskId;
    const subtaskSelected = selectedChild !== null && selectedChild.parent_task_id === task.id;
    const open = isSelected || subtaskSelected;
    // The row carries "done/total" so a collapsed parent still says how much
    // of its own tree is closed. Computed here because the list already owns `childrenOf`.
    const subtasks = childrenOf(task.id);
    return (
      <li
        key={task.id}
        data-open={open ? "true" : undefined}
        className={cx(open && "bg-surface ring-teal/40 rounded-panel my-2 ring-1 ring-inset")}
      >
        <TaskItem
          task={task}
          surface="row"
          subtaskCount={subtasks.length}
          subtaskDone={subtasks.filter((child) => child.status === "done").length}
          onSelect={() => onSelectTask(isSelected ? null : task.id)}
          completeToggle={mayChangeTask(viewer, task)}
          // The panel's own optimistic write paints the tick instantly; the
          // toggle's built-in action (and its undo toast) is for surfaces without one.
          onToggleComplete={() =>
            actions.setStatus(task.id, task.status === "done" ? "todo" : "done")
          }
          selectable={mayChangeTask(viewer, task)}
          selectSlot={!readOnly}
          selected={selected.has(task.id)}
          onToggleSelect={() => toggleSelect(task.id)}
          showCreator
          assigneeName={assigneeName(agents, task)}
        />
        {subtaskSelected ? (
          // docs/03 §4 — a subtask's detail hangs off a thin rail under its parent's row.
          <div className="border-border mx-3 mb-4 border-l pl-3 sm:mx-4">
            <TaskDetail
              task={selectedChild}
              subtasks={childrenOf(selectedChild.id)}
              agents={agents}
              actions={actions}
              pending={busyTaskIds?.has(selectedChild.id) ?? false}
            />
          </div>
        ) : null}
        {isSelected ? (
          <div className="px-3 pb-4 sm:px-4">
            <TaskDetail
              task={task}
              subtasks={subtasks}
              agents={agents}
              actions={actions}
              pending={busyTaskIds?.has(task.id) ?? false}
            />
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <div className="space-y-3">
      {/* The display order is a viewing preference of this panel; the default
          (Urgência) is the docs/03 §4 contract order the list opens with. It shares the
          row with the select-all for the pending tray. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {openRoots.length === 0 || readOnly ? null : (
          <label
            // 32 px tall with a mouse (the chips beside it are too), 44 px under a finger.
            className="control-sm touch-hit text-text-muted inline-flex cursor-pointer items-center gap-2 text-sm"
            title={tr("Select all pending for bulk actions")}
          >
            <input
              type="checkbox"
              data-testid="task-list-select-all"
              aria-label={tr("Select all pending tasks")}
              className="accent-teal size-4 cursor-pointer"
              checked={allPendingSelected}
              onChange={toggleSelectAllPending}
            />
            <span aria-hidden="true">{tr("All", undefined, "feminine")}</span>
          </label>
        )}

        {/* Whose tasks: a viewing filter of this panel, like the sort. */}
        <div
          role="group"
          aria-label={tr("Created by", undefined, "plural")}
          data-testid="task-list-creator"
          className="flex flex-wrap items-center gap-2"
        >
          {CREATOR_FILTERS.map((filter) => (
            <Chip
              key={filter}
              selected={creatorFilter === filter}
              data-testid={`task-list-creator-${filter}`}
              onClick={() => setCreatorFilter(filter)}
            >
              {CREATOR_FILTER_LABEL[filter]}
            </Chip>
          ))}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <label className="label" htmlFor="task-list-sort">
            {tr("Sort")}
          </label>
          <select
            id="task-list-sort"
            data-testid="task-list-sort"
            value={sortMode}
            onChange={(event) => setSortMode(parseTaskSortMode(event.target.value))}
            className={cx(FIELD, "max-w-max")}
          >
            {SORT_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {SORT_MODE_LABEL[mode]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {selected.size === 0 ? null : (
        <div
          className="bg-surface border-teal/40 flex flex-wrap items-center gap-2 rounded-control border-l-2 px-3 py-2"
          data-testid="task-list-selection"
        >
          <span className="text-teal text-sm font-medium tabular-nums">
            {selected.size === 1
              ? tr("{size} selected", { size: selected.size })
              : tr("{size} selected", { size: selected.size }, "plural")}
          </span>
          <BulkActions
            ids={[...selected]}
            onDone={clearSelection}
            applyOverride={actions.bulkApply}
          />
          <button
            type="button"
            onClick={clearSelection}
            className={cx(BUTTON_QUIET, "ml-auto")}
            aria-label={tr("Clear selection")}
          >
            {tr("Clear")}
          </button>
        </div>
      )}

      {openRoots.length === 0 ? (
        <EmptyState
          data-testid="task-list-open-empty"
          title={
            creatorFilter === "all"
              ? tr("Nothing pending")
              : creatorFilter === "mine"
                ? tr("Nothing pending created by you")
                : tr("Nothing pending created by agents")
          }
          description={
            closedRoots.length > 0
              ? tr("Finished work is under Done, below.")
              : creatorFilter === "all"
                ? undefined
                : tr("Choose All to see the rest.")
          }
        />
      ) : (
        <ul className="divide-border/70 divide-y" data-testid="task-list">
          {openRoots.map(renderRoot)}
        </ul>
      )}

      {closedRoots.length === 0 ? null : (
        <section aria-label={tr("Completed tasks")} data-testid="task-list-closed">
          <button
            type="button"
            data-testid="task-list-closed-toggle"
            aria-expanded={showClosed}
            onClick={() => setShowClosed((open) => !open)}
            className={cx(BUTTON_QUIET, "-ml-3")}
          >
            <span aria-hidden="true">{showClosed ? "▾" : "▸"}</span>
            {tr("Done ({count})", { count: closedRoots.length })}
          </button>
          {showClosed ? (
            <ul
              className="divide-border/70 mt-1 divide-y opacity-80"
              data-testid="task-list-closed-items"
            >
              {closedRoots.map(renderRoot)}
            </ul>
          ) : null}
        </section>
      )}
    </div>
  );
}
