/**
 * Deterministic row factories for the data layer's unit tests (and for future /dev routes).
 * Every field gets a fixed default so a test only states what it is actually asserting on.
 */
import { computeAllStats } from "./stats";
import type {
  BoardImageUrlsById,
  BoardProjectRow,
  BoardRow,
  CoverUrlsById,
  GraphSnapshot,
  ProjectEdgeRow,
  ProjectRow,
  ProjectTagRow,
  RegionRow,
  TagRow,
  TaskRow,
} from "./types";
import { sortRegions } from "./types";

const EPOCH = "2026-09-16T09:00:00.000Z";

export const uuid = (n: number, prefix = "0"): string =>
  `${prefix.repeat(8)}-0000-4000-8000-${n.toString().padStart(12, "0")}`;

export const projectId = (n: number): string => uuid(n, "1");
export const taskId = (n: number): string => uuid(n, "2");
export const edgeId = (n: number): string => uuid(n, "3");
export const tagId = (n: number): string => uuid(n, "4");
export const boardId = (n: number): string => uuid(n, "5");
export const regionId = (n: number): string => uuid(n, "6");

export function makeProject(overrides: Partial<ProjectRow> & { id: string }): ProjectRow {
  return {
    slug: `project-${overrides.id.slice(-2)}`,
    name: "Project",
    summary: null,
    context_md: "",
    goals_md: "",
    status: "active",
    position_x: 0,
    position_y: 0,
    created_at: EPOCH,
    updated_at: EPOCH,
    archived_at: null,
    cover_path: null,
    cover_thumb_path: null,
    cover_opacity: 0.35,
    node_size: null,
    phase: "idea",
    phase_note: null,
    phase_updated_at: null,
    phase_updated_by: null,
    ...overrides,
  };
}

export function makeTask(overrides: Partial<TaskRow> & { id: string }): TaskRow {
  return {
    project_id: null,
    parent_task_id: null,
    title: "Task",
    description_md: "",
    status: "todo",
    priority: "medium",
    is_ai_blocker: false,
    assignee_type: "unassigned",
    assignee_id: null,
    repo_id: null,
    created_by: null,
    edited_by: null,
    origin: "seed",
    source: null,
    external_ref: null,
    idempotency_key: null,
    deadline_at: null,
    started_at: null,
    completed_at: null,
    sort_order: 0,
    metadata: {},
    result_md: null,
    archived_at: null,
    deleted_at: null,
    created_at: EPOCH,
    updated_at: EPOCH,
    ...overrides,
  };
}

export function makeEdge(overrides: Partial<ProjectEdgeRow> & { id: string }): ProjectEdgeRow {
  return {
    source_id: projectId(1),
    target_id: projectId(2),
    kind: "relates_to",
    label: null,
    // The column defaults: no per-edge override, never edited.
    style: {},
    created_at: EPOCH,
    updated_at: EPOCH,
    ...overrides,
  };
}

/** A floating tag node. `position` defaults to the column default ("never placed"). */
export function makeTag(overrides: Partial<TagRow> & { id: string }): TagRow {
  return {
    name: "Tag",
    slug: `tag-${overrides.id.slice(-2)}`,
    colour: "teal",
    position: { x: 0, y: 0 },
    created_at: EPOCH,
    ...overrides,
  };
}

export function makeProjectTag(project_id: string, tag_id: string): ProjectTagRow {
  return { project_id, tag_id, created_at: EPOCH };
}

/**
 * A board title card. `position` defaults to `null` ("never placed"), which is the
 * column default too: unlike `tags.position`, a board does not have to encode that as the origin.
 */
export function makeBoard(overrides: Partial<BoardRow> & { id: string }): BoardRow {
  return {
    title: "Board",
    slug: `board-${overrides.id.slice(-2)}`,
    colour: "teal",
    image_path: null,
    image_thumb_path: null,
    image_opacity: 0.35,
    node_width: null,
    node_height: null,
    status: "active",
    position: null,
    created_at: EPOCH,
    updated_at: EPOCH,
    ...overrides,
  };
}

export function makeBoardProject(
  board_id: string,
  project_id: string,
  overrides: Partial<BoardProjectRow> = {},
): BoardProjectRow {
  // `label`/`style` are the spoke's editable half; both start at the column default.
  return { board_id, project_id, label: null, style: {}, created_at: EPOCH, ...overrides };
}

/**
 * A canvas region. The defaults are the column defaults plus the 480x320 box
 * `NewRegionButton` creates, so a test only states the geometry it is actually asserting on.
 */
export function makeRegion(overrides: Partial<RegionRow> & { id: string }): RegionRow {
  return {
    title: "",
    colour: "teal",
    opacity: 0.12,
    x: 0,
    y: 0,
    width: 480,
    height: 320,
    z_index: 0,
    created_at: EPOCH,
    updated_at: EPOCH,
    ...overrides,
  };
}

/** Builds a snapshot with stats already rolled up, exactly like `getGraph()` would. */
export function makeSnapshot(input: {
  projects?: readonly ProjectRow[];
  edges?: readonly ProjectEdgeRow[];
  tasks?: readonly TaskRow[];
  tags?: readonly TagRow[];
  projectTags?: readonly ProjectTagRow[];
  /** Signed cover-thumb URLs by project id; empty unless a test is asserting on covers. */
  coverUrls?: CoverUrlsById;
  /** Boards and their memberships; empty unless a test is asserting on groups. */
  boards?: readonly BoardRow[];
  boardProjects?: readonly BoardProjectRow[];
  /** Signed board-image URLs by board id; empty unless a test is asserting on board images. */
  boardImageUrls?: BoardImageUrlsById;
  /** Background regions; sorted into paint order exactly as `getGraph()` would. */
  regions?: readonly RegionRow[];
}): GraphSnapshot {
  const projects = input.projects ?? [];
  const tasks = input.tasks ?? [];
  return {
    projects,
    edges: input.edges ?? [],
    tasks,
    stats: computeAllStats(projects, tasks),
    tags: input.tags ?? [],
    projectTags: input.projectTags ?? [],
    coverUrls: input.coverUrls ?? {},
    boards: input.boards ?? [],
    boardProjects: input.boardProjects ?? [],
    boardImageUrls: input.boardImageUrls ?? {},
    regions: sortRegions(input.regions ?? []),
  };
}
