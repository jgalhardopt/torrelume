/**
 * Master-list filter state, which lives in the URL so a filtered list is a link.
 *
 * Params (all optional, all additive to `?view=list` and `?project=&task=`):
 *   `project_f=<id>|inbox`   — one project, or the unfiled inbox (`project_id is null`)
 *   `assignee=<id>|none`     — one agent, or "no assignee"
 *   `hitl=1`                 — only tasks an agent is blocked on
 *   `status=a,b,…|all`       — explicit statuses; absent means "open work"
 *   `q=<text>`               — free text over title and project name
 *   `tag=<slug>`             — only tasks whose project wears that tag
 *   `board=<slug>`           — only tasks whose project belongs to that board
 *   `archived=1`             — the archive instead of the live list
 *   `by=mine|agents`         — who created the task: the owner, or agents and Atlas
 *
 * `archived` is a *mode*, not a filter: it swaps the source of the rows (the live snapshot
 * excludes archived tasks, so `MasterList` fetches them with `listArchivedTasks`) and it changes
 * what "no status param" means — open work in the live list, everything in the archive, since
 * every archived task is `done` or `cancelled` and the open-work default would show an empty
 * page. For that reason "limpar filtros" does not leave the archive.
 *
 * `tag` is deliberately the *same* param the canvas writes when a tag pill is clicked
 * (`src/components/canvas/CanvasView.tsx`): one highlight, both views, one shareable link.
 * `board` is the same idea for the group focus, and the two are **mutually exclusive** — the
 * canvas clears one when it sets the other, and `applyFilters` does the same here, because both
 * narrow the list by project and an overlap would silently mean "in the board *and* wearing the
 * tag", which no control on screen offers.
 *
 * `project_f` rather than `project` because `?project=` already means "the slide-over is open
 * on this project" and the two are independent: you can filter the list to project A
 * while reading task detail from project B.
 */
import type { BoardProjectRow, BoardRow, ProjectTagRow, TagRow } from "@/lib/data/types";
import type { Enums } from "@/lib/db/types";
import { matchesCreatorFilter, parseCreatorFilter, type CreatorFilter } from "@/lib/tasks/creator";
import { parseTaskSortMode, type TaskRow, type TaskSortMode } from "@/lib/tasks/sort";

export type TaskStatus = Enums<"task_status">;

export const ALL_STATUSES: readonly TaskStatus[] = [
  "inbox",
  "todo",
  "in_progress",
  "blocked",
  "review",
  "done",
  "cancelled",
];

/** docs/03 §5's default: the list opens on work that is still open. */
export const OPEN_STATUSES: readonly TaskStatus[] = [
  "inbox",
  "todo",
  "in_progress",
  "blocked",
  "review",
];

export const PROJECT_PARAM = "project_f";
export const ASSIGNEE_PARAM = "assignee";
export const HITL_PARAM = "hitl";
export const STATUS_PARAM = "status";
export const QUERY_PARAM = "q";
export const TAG_PARAM = "tag";
export const BOARD_PARAM = "board";
export const ARCHIVED_PARAM = "archived";
/** Display order; absent means the contract default (absolute urgency). */
export const SORT_PARAM = "sort";
/** Who created the task (`mine` | `agents`); absent means everyone. */
export const CREATOR_PARAM = "by";

/** Sentinel values: a `null` column cannot be spelled in a query string. */
export const INBOX_VALUE = "inbox";
export const UNASSIGNED_VALUE = "none";

export type MasterListFilters = {
  /** A project id, `"inbox"` for unfiled tasks, or `null` for every project. */
  readonly projectId: string | null;
  /** An agent id, `"none"` for unassigned, or `null` for everyone. */
  readonly assigneeId: string | null;
  readonly hitlOnly: boolean;
  readonly statuses: readonly TaskStatus[];
  readonly query: string;
  /** A `tags.slug`, or `null` for every tag. Shared with the canvas highlight. */
  readonly tagSlug: string | null;
  /** A `boards.slug`, or `null` for every board. Shared with the canvas group focus. */
  readonly boardSlug: string | null;
  /** Show archived tasks (`archived_at is not null`) instead of the live list. */
  readonly archived: boolean;
  /**
   * Row order. A viewing preference, not a narrowing filter: it never changes *which*
   * rows match, so `isFiltered` ignores it and "limpar filtros" leaves it alone — the select in
   * the toolbar is its own reset (pick "Urgência").
   */
  readonly sortMode: TaskSortMode;
  /**
   * "Só meus" (owner) / "Só agentes" (agents and Atlas) / "Todos". A narrowing filter:
   * `isFiltered` counts it and "limpar filtros" resets it. It never changes the order.
   */
  readonly creator: CreatorFilter;
};

export const DEFAULT_FILTERS: MasterListFilters = {
  projectId: null,
  assigneeId: null,
  hitlOnly: false,
  statuses: OPEN_STATUSES,
  query: "",
  tagSlug: null,
  boardSlug: null,
  archived: false,
  sortMode: "urgency",
  creator: "all",
};

type ReadableParams = { get(name: string): string | null };

const isStatus = (value: string): value is TaskStatus =>
  (ALL_STATUSES as readonly string[]).includes(value);

/**
 * The status set a URL with no `status=` param means. The archive is all-closed work by
 * definition, so "open work" there would render nothing at all.
 */
export const defaultStatuses = (archived: boolean): readonly TaskStatus[] =>
  archived ? ALL_STATUSES : OPEN_STATUSES;

function parseStatuses(raw: string | null, archived: boolean): readonly TaskStatus[] {
  if (raw === null) return defaultStatuses(archived);
  if (raw === "all") return ALL_STATUSES;
  const parsed = raw.split(",").filter(isStatus);
  // An unparseable list is treated as "no filter typed yet" rather than "show nothing".
  return parsed.length === 0 ? defaultStatuses(archived) : parsed;
}

export function parseFilters(params: ReadableParams): MasterListFilters {
  const archived = params.get(ARCHIVED_PARAM) === "1";
  // A hand-edited URL can carry both; `board` wins, for the same reason the canvas prefers it.
  const boardSlug = params.get(BOARD_PARAM);

  return {
    projectId: params.get(PROJECT_PARAM),
    assigneeId: params.get(ASSIGNEE_PARAM),
    hitlOnly: params.get(HITL_PARAM) === "1",
    statuses: parseStatuses(params.get(STATUS_PARAM), archived),
    query: params.get(QUERY_PARAM) ?? "",
    tagSlug: boardSlug === null ? params.get(TAG_PARAM) : null,
    boardSlug,
    archived,
    sortMode: parseTaskSortMode(params.get(SORT_PARAM)),
    creator: parseCreatorFilter(params.get(CREATOR_PARAM)),
  };
}

const sameStatuses = (a: readonly TaskStatus[], b: readonly TaskStatus[]): boolean =>
  a.length === b.length && a.every((status, index) => status === b[index]);

/**
 * Writes `filters` back onto `params`, dropping anything that is at its default so a pristine
 * list has a clean URL. Never touches params it does not own (`view`, `project`, `task`).
 */
export function applyFilters(params: URLSearchParams, filters: MasterListFilters): URLSearchParams {
  const next = new URLSearchParams(params.toString());

  if (filters.projectId === null) next.delete(PROJECT_PARAM);
  else next.set(PROJECT_PARAM, filters.projectId);

  if (filters.assigneeId === null) next.delete(ASSIGNEE_PARAM);
  else next.set(ASSIGNEE_PARAM, filters.assigneeId);

  if (filters.hitlOnly) next.set(HITL_PARAM, "1");
  else next.delete(HITL_PARAM);

  if (filters.archived) next.set(ARCHIVED_PARAM, "1");
  else next.delete(ARCHIVED_PARAM);

  if (filters.sortMode === DEFAULT_FILTERS.sortMode) next.delete(SORT_PARAM);
  else next.set(SORT_PARAM, filters.sortMode);

  if (filters.creator === "all") next.delete(CREATOR_PARAM);
  else next.set(CREATOR_PARAM, filters.creator);

  if (sameStatuses(filters.statuses, defaultStatuses(filters.archived))) next.delete(STATUS_PARAM);
  else if (sameStatuses(filters.statuses, ALL_STATUSES)) next.set(STATUS_PARAM, "all");
  else next.set(STATUS_PARAM, filters.statuses.join(","));

  if (filters.query.trim().length === 0) next.delete(QUERY_PARAM);
  else next.set(QUERY_PARAM, filters.query);

  // Mutually exclusive: setting one always clears the other, exactly as the canvas does.
  if (filters.boardSlug !== null) {
    next.delete(TAG_PARAM);
    next.set(BOARD_PARAM, filters.boardSlug);
  } else {
    next.delete(BOARD_PARAM);
    if (filters.tagSlug === null) next.delete(TAG_PARAM);
    else next.set(TAG_PARAM, filters.tagSlug);
  }

  return next;
}

/**
 * True when any filter is off its default — drives the "limpar filtros" button. `archived` is
 * excluded: it is the mode the list is in, not a filter over it, and clearing the filters must
 * not throw the reader out of the archive.
 */
export function isFiltered(filters: MasterListFilters): boolean {
  return (
    filters.projectId !== null ||
    filters.assigneeId !== null ||
    filters.hitlOnly ||
    filters.creator !== "all" ||
    filters.tagSlug !== null ||
    filters.boardSlug !== null ||
    filters.query.trim().length > 0 ||
    !sameStatuses(filters.statuses, defaultStatuses(filters.archived))
  );
}

/**
 * How many settings behind the "Filtros (n)" button are off their default. The
 * search box is left out (it stays on screen next to the button) and so is the display order (a
 * viewing preference, see `sortMode`). The archive *is* counted here, unlike in `isFiltered`:
 * the button hides the toggle, so the count is the only sign on screen that it is on.
 */
export function activeFilterCount(filters: MasterListFilters): number {
  return [
    filters.projectId !== null,
    filters.assigneeId !== null,
    filters.hitlOnly,
    filters.creator !== "all",
    filters.tagSlug !== null,
    filters.boardSlug !== null,
    !sameStatuses(filters.statuses, defaultStatuses(filters.archived)),
    filters.archived,
  ].filter(Boolean).length;
}

/**
 * The filters that fold behind "Mais filtros" in the 60–80rem toolbar (who created
 * the task, HITL, the archive, the tag and the board): how many of them are on, for the button's
 * "(n)", so a folded filter is never on unseen.
 */
export function foldedFilterCount(filters: MasterListFilters): number {
  return [
    filters.hitlOnly,
    filters.creator !== "all",
    filters.tagSlug !== null,
    filters.boardSlug !== null,
    filters.archived,
  ].filter(Boolean).length;
}

/**
 * "Limpar filtros": every narrowing filter back to its default. The archive mode and the display
 * order stay (see `isFiltered` and `sortMode`), so the reader is not thrown out of the archive.
 */
export function clearedFilters(filters: MasterListFilters): Partial<MasterListFilters> {
  return {
    projectId: null,
    assigneeId: null,
    hitlOnly: false,
    creator: "all",
    query: "",
    tagSlug: null,
    boardSlug: null,
    statuses: defaultStatuses(filters.archived),
  };
}

/** One status chip pressed: on → off, off → on, keeping the canonical status order. */
export function toggledStatus(
  filters: MasterListFilters,
  status: TaskStatus,
): Partial<MasterListFilters> {
  const statuses = filters.statuses.includes(status)
    ? filters.statuses.filter((candidate) => candidate !== status)
    : ALL_STATUSES.filter(
        (candidate) => candidate === status || filters.statuses.includes(candidate),
      );
  return { statuses };
}

/**
 * Entering or leaving the archive also moves the *default* status set (open work → everything),
 * so a status set the reader never touched follows the mode instead of pinning the old default
 * into the URL.
 */
export function toggledArchive(filters: MasterListFilters): Partial<MasterListFilters> {
  const archived = !filters.archived;
  const untouched = sameStatuses(filters.statuses, defaultStatuses(filters.archived));
  return { archived, ...(untouched ? { statuses: defaultStatuses(archived) } : {}) };
}

/** One joined row of the table: the task plus the labels the columns need. */
export type MasterRow = {
  readonly task: TaskRow;
  readonly projectName: string;
  readonly assigneeName: string | null;
  /** The tags of the task's project (empty for an unfiled inbox task). */
  readonly tags: readonly TagRow[];
  /** The boards the task's project belongs to (empty for an unfiled inbox task). */
  readonly boards?: readonly BoardRow[];
};

/**
 * `project_id` → its tags, built once per snapshot.
 *
 * Tags hang off the *project*, not the task, so a row inherits whatever its project wears;
 * an unfiled inbox task has no project and therefore no tags.
 */
export function tagsByProject(
  tags: readonly TagRow[],
  projectTags: readonly ProjectTagRow[],
): ReadonlyMap<string, readonly TagRow[]> {
  const byId = new Map(tags.map((tag) => [tag.id, tag]));
  const result = new Map<string, TagRow[]>();

  for (const link of projectTags) {
    const tag = byId.get(link.tag_id);
    if (tag === undefined) continue;
    const bucket = result.get(link.project_id);
    if (bucket === undefined) result.set(link.project_id, [tag]);
    else bucket.push(tag);
  }

  return result;
}

/**
 * `project_id` → the boards it belongs to, built once per snapshot. The board counterpart of
 * `tagsByProject`: membership hangs off the *project*, so a row inherits its project's groups and
 * an unfiled inbox task belongs to none.
 */
export function boardsByProject(
  boards: readonly BoardRow[],
  boardProjects: readonly BoardProjectRow[],
): ReadonlyMap<string, readonly BoardRow[]> {
  const byId = new Map(boards.map((board) => [board.id, board]));
  const result = new Map<string, BoardRow[]>();

  for (const link of boardProjects) {
    const board = byId.get(link.board_id);
    if (board === undefined) continue;
    const bucket = result.get(link.project_id);
    if (bucket === undefined) result.set(link.project_id, [board]);
    else bucket.push(board);
  }

  return result;
}

export function matchesFilters(
  row: MasterRow,
  filters: MasterListFilters,
  /** See `matchesCreatorFilter`. */
  me: string | null = null,
): boolean {
  const { task } = row;

  if (filters.projectId !== null) {
    const matches =
      filters.projectId === INBOX_VALUE
        ? task.project_id === null
        : task.project_id === filters.projectId;
    if (!matches) return false;
  }

  if (filters.assigneeId !== null) {
    const matches =
      filters.assigneeId === UNASSIGNED_VALUE
        ? task.assignee_id === null
        : task.assignee_id === filters.assigneeId;
    if (!matches) return false;
  }

  if (filters.hitlOnly && !task.is_ai_blocker) return false;

  if (!matchesCreatorFilter(task, filters.creator, me)) return false;

  if (filters.tagSlug !== null && !row.tags.some((tag) => tag.slug === filters.tagSlug)) {
    return false;
  }

  if (
    filters.boardSlug !== null &&
    !(row.boards ?? []).some((board) => board.slug === filters.boardSlug)
  ) {
    return false;
  }

  if (!filters.statuses.includes(task.status)) return false;

  const query = filters.query.trim().toLowerCase();
  if (query.length > 0) {
    const haystack = `${task.title} ${row.projectName} ${row.assigneeName ?? ""}`.toLowerCase();
    if (!haystack.includes(query)) return false;
  }

  return true;
}
