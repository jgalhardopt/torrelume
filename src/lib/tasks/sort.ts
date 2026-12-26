/**
 * Absolute-urgency sort for tasks — docs/02-API-CONTRACTS.md ("sorted HITL > priority > deadline")
 * and docs/03-DESIGN-SYSTEM.md §5 ("Default sort = absolute urgency (HITL desc, priority asc,
 * deadline asc)"). Neither doc names a final tie-break for tasks sharing HITL/priority/deadline;
 * this implementation uses `created_at` ascending (older first) as specified, matching
 * the "stable" requirement without depending on array insertion order alone.
 */
import { langTag } from "@/i18n/config";
import { tr } from "@/i18n/work";
import type { Tables } from "@/lib/db/types";

export type TaskRow = Tables<"tasks">;

/** Lower rank = more urgent. */
export const PRIORITY_RANK: Record<TaskRow["priority"], number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

/**
 * A single composite urgency number for display/debug purposes (e.g. sorting a badge count,
 * or picking a glow intensity). Higher = more urgent. This is NOT what `sortByAbsoluteUrgency`
 * uses internally — that function compares fields directly, field by field, to guarantee the
 * exact tie-break order the contract calls for.
 */
export function urgencyScore(task: TaskRow, now: Date = new Date()): number {
  const hitlScore = task.is_ai_blocker ? 1000 : 0;
  const priorityScore = (3 - PRIORITY_RANK[task.priority]) * 100; // urgent=300 … low=0

  let deadlineScore = 0;
  if (task.deadline_at) {
    const hoursLeft = (new Date(task.deadline_at).getTime() - now.getTime()) / 3_600_000;
    deadlineScore = hoursLeft < 0 ? 100 : Math.max(0, 100 - hoursLeft);
  }

  return hitlScore + priorityScore + deadlineScore;
}

function compareDeadline(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1; // no deadline sorts after any deadline
  if (b === null) return -1;
  return new Date(a).getTime() - new Date(b).getTime();
}

function compareTime(a: string, b: string): number {
  return new Date(a).getTime() - new Date(b).getTime();
}

function compareCreatedAt(a: string, b: string): number {
  return compareTime(a, b);
}

/**
 * Sort tasks by absolute urgency: HITL (is_ai_blocker) first, then priority rank
 * (urgent → high → medium → low), then deadline proximity (soonest first, no deadline last),
 * then created_at ascending (older first) as the final, deterministic tie-break.
 *
 * Pure: never mutates the input array. Stable: equal-ranked tasks keep their relative order
 * (guaranteed both by Array#sort's spec-stability and by the explicit created_at tie-break).
 */
export function sortByAbsoluteUrgency<T extends TaskRow>(tasks: readonly T[]): T[] {
  return [...tasks].sort((a, b) => {
    if (a.is_ai_blocker !== b.is_ai_blocker) return a.is_ai_blocker ? -1 : 1;

    const priorityDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (priorityDiff !== 0) return priorityDiff;

    const deadlineDiff = compareDeadline(a.deadline_at, b.deadline_at);
    if (deadlineDiff !== 0) return deadlineDiff;

    return compareCreatedAt(a.created_at, b.created_at);
  });
}

/* -------------------------------------------------------------------------- */
/* User-selectable display orders                                    */
/* -------------------------------------------------------------------------- */

/**
 * The display orders the UI may offer. The contract default (docs/02, docs/03 §5) stays
 * absolute urgency — loaders, the agent API and share DTOs keep promising
 * `sortByAbsoluteUrgency` and nothing else; the other modes are a viewing preference for the
 * master list (`?sort=`) and the project panel, not a second contract.
 *
 * Directions are fixed per mode (there is no direction toggle):
 * - `title`    — A→Z, the language's collation (case- and accent-insensitive, numeric-aware)
 * - `created`  — newest first
 * - `updated`  — most recently modified first
 * - `deadline` — soonest deadline first, tasks without a deadline last
 */
export type TaskSortMode = "urgency" | "title" | "created" | "updated" | "deadline";

export const SORT_MODES: readonly TaskSortMode[] = [
  "urgency",
  "title",
  "created",
  "updated",
  "deadline",
];

/** Labels for the sort selects (docs/03 §6). */
export const SORT_MODE_LABEL: Record<TaskSortMode, string> = {
  urgency: tr("Urgency"),
  title: tr("Name (A–Z)"),
  created: tr("Created (newest)"),
  updated: tr("Updated (newest)"),
  deadline: tr("Deadline (soonest)"),
};

/**
 * Accent- and case-insensitive so "Ação" sorts under A and not after "Z" (reading order);
 * `numeric` keeps "Passo 2" before "Passo 10".
 */
const TITLE_COLLATOR = new Intl.Collator(langTag(), { sensitivity: "base", numeric: true });

const isSortMode = (value: string): value is TaskSortMode =>
  (SORT_MODES as readonly string[]).includes(value);

/** Absent or hand-typed garbage falls back to the contract default — never throws. */
export function parseTaskSortMode(raw: string | null): TaskSortMode {
  return raw !== null && isSortMode(raw) ? raw : "urgency";
}

/**
 * Sort tasks by one of the selectable display orders. Pure (never mutates the input) and
 * deterministic: every mode ends in an explicit tie-break — title modes fall back to
 * `created_at` ascending, date modes to the title — so equal-valued rows never depend
 * on array insertion order alone.
 */
export function sortTasks<T extends TaskRow>(
  tasks: readonly T[],
  mode: TaskSortMode = "urgency",
): T[] {
  switch (mode) {
    case "urgency":
      return sortByAbsoluteUrgency(tasks);
    case "title":
      return [...tasks].sort(
        (a, b) =>
          TITLE_COLLATOR.compare(a.title, b.title) || compareCreatedAt(a.created_at, b.created_at),
      );
    case "created":
      return [...tasks].sort(
        (a, b) =>
          compareTime(b.created_at, a.created_at) || TITLE_COLLATOR.compare(a.title, b.title),
      );
    case "updated":
      return [...tasks].sort(
        (a, b) =>
          compareTime(b.updated_at, a.updated_at) || TITLE_COLLATOR.compare(a.title, b.title),
      );
    case "deadline":
      return [...tasks].sort(
        (a, b) =>
          compareDeadline(a.deadline_at, b.deadline_at) ||
          compareCreatedAt(a.created_at, b.created_at),
      );
  }
}
