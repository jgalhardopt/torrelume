/**
 * Pure reducer applying one Supabase Realtime `postgres_changes` event to a
 * `GraphSnapshot`. No React, no Supabase imports: `useLiveGraph` adapts the payload
 * (`toGraphChange`) and this file does the state maths, so both are testable on their own.
 *
 * Invariants kept identical to `getGraph()` (`./loaders`), because the hook resets to a
 * freshly loaded snapshot on every server refresh and the two must agree:
 *   1. `projects` holds non-archived projects only;
 *   2. `tasks` holds the tasks of those projects plus unfiled inbox tasks (`project_id null`);
 *   3. `edges` holds edges whose endpoints are both in `projects`;
 *   4. `stats` has exactly one entry per project;
 *   5. `tags` holds every tag (a tag is a canvas node even with no project), while
 *      `projectTags` only holds links whose project is in `projects`;
 *   6. `boards` / `boardProjects` follow rule 5 exactly: a board is a title card on the
 *      canvas whether or not it currently groups anything;
 *   7. `regions` holds every region in paint order. A region references nothing, so it
 *      has no "only while its project is rendered" rule — only the order has to be maintained,
 *      because `getGraph()` sorts server-side and the two must agree.
 *
 * `coverUrls` (and `boardImageUrls`) is the one kind of field this reducer cannot
 * maintain: the URLs are short-lived signatures over a private bucket
 * (`20260916000020_covers_private.sql`) and only the server can mint them.
 * The existing map is therefore carried forward as-is — a project that gains or changes a cover
 * over Realtime keeps painting whatever it had (or nothing) until the next server render, which
 * `router.refresh()` triggers right after a commit. Losing a project drops its entry, because a
 * stale key would resurrect the cover if the same id came back.
 *
 * A change that is invisible under those rules returns the *same* snapshot reference, so React
 * can skip the re-render. Only the projects a change touches get their stats recomputed.
 */
import type {
  BoardProjectRow,
  BoardRow,
  GraphSnapshot,
  ProjectEdgeRow,
  ProjectRow,
  ProjectStatsById,
  ProjectTagRow,
  RegionRow,
  TagRow,
  TaskRow,
} from "./types";
import { sortRegions } from "./types";
import { computeProjectStats } from "./stats";

export type ChangeTable =
  | "tasks"
  | "projects"
  | "project_edges"
  | "tags"
  | "project_tags"
  | "boards"
  | "board_projects"
  | "regions";

type RowByTable = {
  tasks: TaskRow;
  projects: ProjectRow;
  project_edges: ProjectEdgeRow;
  tags: TagRow;
  project_tags: ProjectTagRow;
  boards: BoardRow;
  board_projects: BoardProjectRow;
  regions: RegionRow;
};

/**
 * The replica identity each table sends on `DELETE` — i.e. its primary key. Every table here
 * keeps the Postgres default, so `project_tags` (composite PK, docs/01 §9.3) is the one that
 * arrives without an `id`.
 */
type DeleteKeyByTable = {
  tasks: { readonly id: string };
  projects: { readonly id: string };
  project_edges: { readonly id: string };
  tags: { readonly id: string };
  project_tags: { readonly project_id: string; readonly tag_id: string };
  boards: { readonly id: string };
  board_projects: { readonly board_id: string; readonly project_id: string };
  regions: { readonly id: string };
};

/**
 * One decoded change. `DELETE` only carries the replica identity (the primary key) unless the
 * table is set to `replica identity full`, hence `Partial<Row> & DeleteKey`.
 */
export type GraphChange<T extends ChangeTable = ChangeTable> = T extends ChangeTable
  ? | { readonly table: T; readonly eventType: "INSERT"; readonly new: RowByTable[T] }
    | {
        readonly table: T;
        readonly eventType: "UPDATE";
        readonly new: RowByTable[T];
        readonly old?: Partial<RowByTable[T]> | null;
      }
    | {
        readonly table: T;
        readonly eventType: "DELETE";
        readonly old: Partial<RowByTable[T]> & DeleteKeyByTable[T];
      }
  : never;

const CHANGE_TABLES: readonly ChangeTable[] = [
  "tasks",
  "projects",
  "project_edges",
  "tags",
  "project_tags",
  "boards",
  "board_projects",
  "regions",
];

/** `docs/01` §3 defines both markers; either one archives a project. */
export const isArchivedProject = (project: ProjectRow): boolean =>
  project.archived_at !== null || project.status === "archived";

/**
 * Replace a row by id, or add it. Postgres leaves a large text column out of an UPDATE that did not
 * touch it (TOAST), and Realtime then sends the row without that key, so the event goes over the row
 * we already have instead of taking its place.
 */
const replaceOrAppend = <T extends { id: string }>(rows: readonly T[], row: T): T[] => {
  const index = rows.findIndex((candidate) => candidate.id === row.id);
  if (index === -1) return [...rows, row];
  const next = [...rows];
  next[index] = { ...rows[index], ...row };
  return next;
};

/**
 * The same missing columns on a row we do not have yet (a task moved in from an archived project):
 * empty until the next server read brings the text, because every reader expects a string.
 */
const TASK_TEXT = { description_md: "", result_md: null, metadata: {} } as const;
const PROJECT_TEXT = { context_md: "", goals_md: "", summary: null, phase_note: null } as const;

const withoutId = <T extends { id: string }>(rows: readonly T[], id: string): T[] =>
  rows.filter((row) => row.id !== id);

/** Recompute `project_stats` for the given projects only; everything else keeps its row. */
function recomputeStats(
  snapshotStats: ProjectStatsById,
  projects: readonly ProjectRow[],
  tasks: readonly TaskRow[],
  affected: ReadonlySet<string>,
): ProjectStatsById {
  if (affected.size === 0) return snapshotStats;

  const stats: ProjectStatsById = { ...snapshotStats };
  for (const project of projects) {
    if (affected.has(project.id)) stats[project.id] = computeProjectStats(project, tasks);
  }
  return stats;
}

const projectIds = (snapshot: GraphSnapshot): Set<string> =>
  new Set(snapshot.projects.map((project) => project.id));

/** Archiving or deleting a project takes its edges, its tasks and its stats row with it. */
function removeProject(snapshot: GraphSnapshot, id: string): GraphSnapshot {
  if (!snapshot.projects.some((project) => project.id === id)) return snapshot;

  const stats: ProjectStatsById = { ...snapshot.stats };
  delete stats[id];

  const coverUrls: Record<string, string> = { ...snapshot.coverUrls };
  delete coverUrls[id];

  return {
    ...snapshot,
    coverUrls,
    projects: withoutId(snapshot.projects, id),
    edges: snapshot.edges.filter((edge) => edge.source_id !== id && edge.target_id !== id),
    tasks: snapshot.tasks.filter((task) => task.project_id !== id),
    stats,
    // A tag whose only project just went away stays on the canvas; only the link goes.
    projectTags: snapshot.projectTags.filter((link) => link.project_id !== id),
    // Same for a board: the title card survives losing its last member.
    boardProjects: snapshot.boardProjects.filter((link) => link.project_id !== id),
  };
}

function applyTaskChange(snapshot: GraphSnapshot, change: GraphChange<"tasks">): GraphSnapshot {
  const visible = projectIds(snapshot);
  const affected = new Set<string>();

  if (change.eventType === "DELETE") {
    const existing = snapshot.tasks.find((task) => task.id === change.old.id);
    if (existing === undefined) return snapshot;
    if (existing.project_id !== null) affected.add(existing.project_id);

    const tasks = withoutId(snapshot.tasks, existing.id);
    return {
      ...snapshot,
      tasks,
      stats: recomputeStats(snapshot.stats, snapshot.projects, tasks, affected),
    };
  }

  const row = change.new;
  const existing = snapshot.tasks.find((task) => task.id === row.id);
  if (existing !== undefined && existing.project_id !== null) affected.add(existing.project_id);

  // An archived or soft-deleted task leaves the live graph, exactly as
  // `selectTasks` excludes it. Without this, a Realtime archive/delete (the action or the nightly
  // sweep) would leave the row on the canvas in every other tab until a manual refresh.
  if (row.archived_at !== null || row.deleted_at !== null) {
    if (row.project_id !== null) affected.add(row.project_id);
    if (existing === undefined) return snapshot;
    const tasks = withoutId(snapshot.tasks, row.id);
    return {
      ...snapshot,
      tasks,
      stats: recomputeStats(snapshot.stats, snapshot.projects, tasks, affected),
    };
  }

  // The task now belongs to a project the snapshot does not render (archived, or hidden by RLS).
  if (row.project_id !== null && !visible.has(row.project_id)) {
    if (existing === undefined) return snapshot;
    const tasks = withoutId(snapshot.tasks, row.id);
    return {
      ...snapshot,
      tasks,
      stats: recomputeStats(snapshot.stats, snapshot.projects, tasks, affected),
    };
  }

  if (row.project_id !== null) affected.add(row.project_id);

  const tasks = replaceOrAppend(
    snapshot.tasks,
    existing === undefined ? { ...TASK_TEXT, ...row } : row,
  );
  return {
    ...snapshot,
    tasks,
    stats: recomputeStats(snapshot.stats, snapshot.projects, tasks, affected),
  };
}

function applyProjectChange(
  snapshot: GraphSnapshot,
  change: GraphChange<"projects">,
): GraphSnapshot {
  if (change.eventType === "DELETE") return removeProject(snapshot, change.old.id);

  const row = change.new;
  if (isArchivedProject(row)) return removeProject(snapshot, row.id);

  const known = snapshot.projects.some((project) => project.id === row.id);
  const projects = replaceOrAppend(snapshot.projects, known ? row : { ...PROJECT_TEXT, ...row });
  const stats: ProjectStatsById =
    row.id in snapshot.stats
      ? snapshot.stats // project columns never feed project_stats; the tasks did not change
      : { ...snapshot.stats, [row.id]: computeProjectStats(row, snapshot.tasks) };

  // A *new* cover cannot be signed here (only the server holds the key), so the row simply keeps
  // whatever the last server render signed and the next one fills the gap. A *removed* cover is
  // different: the signature in hand still resolves, so leaving it would keep painting a cover
  // the owner just deleted.
  const coverUrls =
    row.cover_thumb_path === null && row.id in snapshot.coverUrls
      ? Object.fromEntries(
          Object.entries(snapshot.coverUrls).filter(([projectId]) => projectId !== row.id),
        )
      : snapshot.coverUrls;

  return { ...snapshot, projects, stats, coverUrls };
}

function applyEdgeChange(
  snapshot: GraphSnapshot,
  change: GraphChange<"project_edges">,
): GraphSnapshot {
  if (change.eventType === "DELETE") {
    const edges = withoutId(snapshot.edges, change.old.id);
    return edges.length === snapshot.edges.length ? snapshot : { ...snapshot, edges };
  }

  const row = change.new;
  const visible = projectIds(snapshot);

  if (!visible.has(row.source_id) || !visible.has(row.target_id)) {
    const edges = withoutId(snapshot.edges, row.id);
    return edges.length === snapshot.edges.length ? snapshot : { ...snapshot, edges };
  }

  return { ...snapshot, edges: replaceOrAppend(snapshot.edges, row) };
}

/* -------------------------------------------------------------------------- */
/* Tags and project_tags                                                      */
/* -------------------------------------------------------------------------- */

const sameLink = (a: ProjectTagRow, b: { project_id: string; tag_id: string }): boolean =>
  a.project_id === b.project_id && a.tag_id === b.tag_id;

function applyTagChange(snapshot: GraphSnapshot, change: GraphChange<"tags">): GraphSnapshot {
  if (change.eventType === "DELETE") {
    const { id } = change.old;
    const tags = withoutId(snapshot.tags, id);
    // `project_tags` cascades from `tags` in Postgres, but the cascade produces no Realtime
    // event for the child rows, so the links are dropped here too, even when the
    // tag itself is already gone: a link re-applied on a fresh read that no longer has the tag
    // would otherwise outlive it.
    const projectTags = snapshot.projectTags.filter((link) => link.tag_id !== id);
    if (
      tags.length === snapshot.tags.length &&
      projectTags.length === snapshot.projectTags.length
    ) {
      return snapshot;
    }
    return { ...snapshot, tags, projectTags };
  }

  return { ...snapshot, tags: replaceOrAppend(snapshot.tags, change.new) };
}

function applyProjectTagChange(
  snapshot: GraphSnapshot,
  change: GraphChange<"project_tags">,
): GraphSnapshot {
  // The key is composite (docs/01 §9.3), so these rows are matched on the pair, not an id.
  if (change.eventType === "DELETE") {
    const projectTags = snapshot.projectTags.filter((link) => !sameLink(link, change.old));
    return projectTags.length === snapshot.projectTags.length
      ? snapshot
      : { ...snapshot, projectTags };
  }

  const row = change.new;

  // Same invariant as `edges`: a link to a project the snapshot does not render is dropped.
  if (!projectIds(snapshot).has(row.project_id)) {
    const projectTags = snapshot.projectTags.filter((link) => !sameLink(link, row));
    return projectTags.length === snapshot.projectTags.length
      ? snapshot
      : { ...snapshot, projectTags };
  }

  const index = snapshot.projectTags.findIndex((link) => sameLink(link, row));
  if (index === -1) return { ...snapshot, projectTags: [...snapshot.projectTags, row] };

  const projectTags = [...snapshot.projectTags];
  projectTags[index] = row;
  return { ...snapshot, projectTags };
}

/* -------------------------------------------------------------------------- */
/* Boards and board_projects                                                  */
/* -------------------------------------------------------------------------- */

const sameMember = (a: BoardProjectRow, b: { board_id: string; project_id: string }): boolean =>
  a.board_id === b.board_id && a.project_id === b.project_id;

function applyBoardChange(snapshot: GraphSnapshot, change: GraphChange<"boards">): GraphSnapshot {
  if (change.eventType === "DELETE") {
    const { id } = change.old;
    const boards = withoutId(snapshot.boards, id);

    // `board_projects` cascades in Postgres, but the cascade emits no Realtime event for the
    // child rows, so the memberships — and the board's signed image URL — are dropped here.
    // Even when the board itself is already gone (a re-applied membership).
    const boardProjects = snapshot.boardProjects.filter((link) => link.board_id !== id);
    if (
      boards.length === snapshot.boards.length &&
      boardProjects.length === snapshot.boardProjects.length &&
      !(id in snapshot.boardImageUrls)
    ) {
      return snapshot;
    }
    const boardImageUrls: Record<string, string> = { ...snapshot.boardImageUrls };
    delete boardImageUrls[id];
    return { ...snapshot, boards, boardProjects, boardImageUrls };
  }

  const row = change.new;

  // Same rule as a project cover: only the server can mint a signature, so a *new* image waits
  // for the next server render, while a *removed* one has to drop now — the URL in hand would
  // otherwise keep painting an image the owner just deleted.
  const boardImageUrls =
    row.image_thumb_path === null && row.id in snapshot.boardImageUrls
      ? Object.fromEntries(
          Object.entries(snapshot.boardImageUrls).filter(([boardId]) => boardId !== row.id),
        )
      : snapshot.boardImageUrls;

  return { ...snapshot, boards: replaceOrAppend(snapshot.boards, row), boardImageUrls };
}

function applyBoardProjectChange(
  snapshot: GraphSnapshot,
  change: GraphChange<"board_projects">,
): GraphSnapshot {
  // Composite key (docs/01 §9.7), so these rows are matched on the pair, not an id.
  if (change.eventType === "DELETE") {
    const boardProjects = snapshot.boardProjects.filter((link) => !sameMember(link, change.old));
    return boardProjects.length === snapshot.boardProjects.length
      ? snapshot
      : { ...snapshot, boardProjects };
  }

  const row = change.new;

  if (!projectIds(snapshot).has(row.project_id)) {
    const boardProjects = snapshot.boardProjects.filter((link) => !sameMember(link, row));
    return boardProjects.length === snapshot.boardProjects.length
      ? snapshot
      : { ...snapshot, boardProjects };
  }

  const index = snapshot.boardProjects.findIndex((link) => sameMember(link, row));
  if (index === -1) return { ...snapshot, boardProjects: [...snapshot.boardProjects, row] };

  const boardProjects = [...snapshot.boardProjects];
  boardProjects[index] = row;
  return { ...snapshot, boardProjects };
}

/* -------------------------------------------------------------------------- */
/* Regions                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * A region is the simplest row on the canvas: it points at nothing, so nothing can make it
 * invisible and there is no cascade to mirror. The only invariant worth keeping is the paint
 * order, which `getGraph()` applies server-side — an INSERT or a `z_index` UPDATE has to be
 * re-sorted here or the same two overlapping regions would stack differently in two tabs.
 */
function applyRegionChange(snapshot: GraphSnapshot, change: GraphChange<"regions">): GraphSnapshot {
  if (change.eventType === "DELETE") {
    const regions = withoutId(snapshot.regions, change.old.id);
    return regions.length === snapshot.regions.length ? snapshot : { ...snapshot, regions };
  }

  return { ...snapshot, regions: sortRegions(replaceOrAppend(snapshot.regions, change.new)) };
}

/** Apply one decoded change. Pure: never mutates `snapshot`. */
export function applyChange(snapshot: GraphSnapshot, change: GraphChange): GraphSnapshot {
  switch (change.table) {
    case "tasks":
      return applyTaskChange(snapshot, change);
    case "projects":
      return applyProjectChange(snapshot, change);
    case "project_edges":
      return applyEdgeChange(snapshot, change);
    case "tags":
      return applyTagChange(snapshot, change);
    case "project_tags":
      return applyProjectTagChange(snapshot, change);
    case "boards":
      return applyBoardChange(snapshot, change);
    case "board_projects":
      return applyBoardProjectChange(snapshot, change);
    case "regions":
      return applyRegionChange(snapshot, change);
  }
}

/**
 * Put a fresh server snapshot under changes Realtime delivered
 * after that read was asked for. Such a change may have committed after the server read its
 * table, so it is applied again on top, in delivery order: one channel delivers in commit order,
 * so the last version applied is the one the database ended with (even when `moddatetime`, which
 * stamps the transaction's start, gave it the older `updated_at`). Re-applying a version the read
 * already holds changes nothing: rows are replaced by id, links upserted by key, deletes are
 * idempotent. Which changes to pass is `useLiveGraph`'s call; this only folds them.
 */
export function rebaseChanges(
  fresh: GraphSnapshot,
  changes: readonly GraphChange[],
): GraphSnapshot {
  return changes.reduce(applyChange, fresh);
}

/** The subset of `RealtimePostgresChangesPayload` this reducer needs. */
export type RealtimeChangePayload = {
  readonly eventType?: string;
  readonly schema?: string;
  readonly table?: string;
  readonly new?: Record<string, unknown> | null;
  readonly old?: Record<string, unknown> | null;
};

const isChangeTable = (table: string | undefined): table is ChangeTable =>
  table !== undefined && (CHANGE_TABLES as readonly string[]).includes(table);

const text = (row: Record<string, unknown> | null | undefined, key: string): string | null =>
  row !== null && row !== undefined && typeof row[key] === "string" ? (row[key] as string) : null;

const rowId = (row: Record<string, unknown> | null | undefined): string | null => text(row, "id");

/**
 * `project_tags` and `board_projects` have no `id`: their replica identity is the composite
 * primary key, so both halves have to be present for a delete to be actionable.
 */
const hasKey = (table: ChangeTable, row: Record<string, unknown> | null | undefined): boolean => {
  if (table === "project_tags") {
    return text(row, "project_id") !== null && text(row, "tag_id") !== null;
  }
  if (table === "board_projects") {
    return text(row, "board_id") !== null && text(row, "project_id") !== null;
  }
  return rowId(row) !== null;
};

/**
 * Validate a Realtime payload into a `GraphChange`, or `null` when it is for another table or
 * arrives without a usable row. The row itself is trusted (it is our own table, filtered by
 * RLS) — only its shape is checked here.
 */
export function toGraphChange(payload: RealtimeChangePayload): GraphChange | null {
  const { table, eventType } = payload;
  if (!isChangeTable(table)) return null;
  if (payload.schema !== undefined && payload.schema !== "public") return null;

  if (eventType === "INSERT" || eventType === "UPDATE") {
    if (!hasKey(table, payload.new)) return null;
    return {
      table,
      eventType,
      new: payload.new,
      old: payload.old ?? null,
    } as unknown as GraphChange;
  }

  if (eventType === "DELETE") {
    if (!hasKey(table, payload.old)) return null;
    return { table, eventType, old: payload.old } as unknown as GraphChange;
  }

  return null;
}
