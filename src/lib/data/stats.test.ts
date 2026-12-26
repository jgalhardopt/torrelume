import { describe, expect, it } from "vitest";
import { makeProject, makeTask, projectId, taskId } from "./fixtures";
import { computeAllStats, computeProjectStats, isOpenTask } from "./stats";
import type { ProjectStats } from "./types";

const A = projectId(1);
const B = projectId(2);
const C = projectId(3);

const projectA = makeProject({ id: A, slug: "alpha" });
const projectB = makeProject({ id: B, slug: "beta" });
const projectC = makeProject({ id: C, slug: "gamma" });

/**
 * Hand-computed fixture for project A (see the view SQL quoted in ./stats):
 *   open tasks  : t1 t2 t3 t6 t7            → pending_count     = 5
 *   open + HITL : t3 t7                     → hitl_count        = 2
 *   in_progress + ai : t2 t7                → ai_working_count  = 2
 *   min(priority) over open: urgent (t1)    → highest_priority  = 'urgent'
 *   min(deadline) over open: 2026-09-18 (t2)→ nearest_deadline  = '2026-09-18T12:00:00.000Z'
 *   status = 'done': t4                     → done_count        = 1
 * t5 is cancelled: counted nowhere. t8 belongs to B, t9 is unfiled — neither joins to A.
 */
const tasks = [
  makeTask({
    id: taskId(1),
    project_id: A,
    status: "todo",
    priority: "urgent",
    deadline_at: "2026-09-20T12:00:00.000Z",
  }),
  makeTask({
    id: taskId(2),
    project_id: A,
    status: "in_progress",
    priority: "high",
    assignee_type: "ai",
    deadline_at: "2026-09-18T12:00:00.000Z",
  }),
  makeTask({
    id: taskId(3),
    project_id: A,
    status: "blocked",
    priority: "low",
    is_ai_blocker: true,
  }),
  makeTask({
    id: taskId(4),
    project_id: A,
    status: "done",
    priority: "urgent",
    deadline_at: "2026-09-01T12:00:00.000Z",
  }),
  makeTask({
    id: taskId(5),
    project_id: A,
    status: "cancelled",
    priority: "urgent",
    is_ai_blocker: true,
    deadline_at: "2026-09-02T12:00:00.000Z",
  }),
  makeTask({ id: taskId(6), project_id: A, status: "review", priority: "medium" }),
  makeTask({
    id: taskId(7),
    project_id: A,
    status: "in_progress",
    priority: "medium",
    assignee_type: "ai",
    is_ai_blocker: true,
    deadline_at: "2026-09-25T12:00:00.000Z",
  }),
  makeTask({ id: taskId(8), project_id: B, status: "todo", priority: "urgent" }),
  makeTask({ id: taskId(9), project_id: null, status: "inbox", priority: "urgent" }),
] as const;

const EXPECTED_A: ProjectStats = {
  project_id: A,
  pending_count: 5,
  hitl_count: 2,
  ai_working_count: 2,
  highest_priority: "urgent",
  nearest_deadline: "2026-09-18T12:00:00.000Z",
  done_count: 1,
  archived_count: 0,
};

describe("isOpenTask", () => {
  it("treats every status except done and cancelled as open", () => {
    const open = ["inbox", "todo", "in_progress", "blocked", "review"] as const;
    for (const status of open) expect(isOpenTask({ status })).toBe(true);
    expect(isOpenTask({ status: "done" })).toBe(false);
    expect(isOpenTask({ status: "cancelled" })).toBe(false);
  });
});

describe("computeProjectStats", () => {
  it("reproduces the view row for a mixed project", () => {
    expect(computeProjectStats(projectA, tasks)).toEqual(EXPECTED_A);
  });

  it("ignores tasks of other projects and unfiled inbox tasks", () => {
    expect(computeProjectStats(projectB, tasks)).toEqual({
      project_id: B,
      pending_count: 1,
      hitl_count: 0,
      ai_working_count: 0,
      highest_priority: "urgent",
      nearest_deadline: null,
      done_count: 0,
      archived_count: 0,
    });
  });

  it("returns an all-zero row for a project with no tasks (the LEFT JOIN case)", () => {
    expect(computeProjectStats(projectC, tasks)).toEqual({
      project_id: C,
      pending_count: 0,
      hitl_count: 0,
      ai_working_count: 0,
      highest_priority: null,
      nearest_deadline: null,
      done_count: 0,
      archived_count: 0,
    });
  });

  it("nulls highest_priority and nearest_deadline when every task is closed", () => {
    const closed = [
      makeTask({
        id: taskId(10),
        project_id: C,
        status: "done",
        priority: "urgent",
        deadline_at: "2026-09-10T00:00:00.000Z",
      }),
      makeTask({
        id: taskId(11),
        project_id: C,
        status: "cancelled",
        priority: "high",
        deadline_at: "2026-09-11T00:00:00.000Z",
      }),
      makeTask({ id: taskId(12), project_id: C, status: "done", priority: "low" }),
    ];

    expect(computeProjectStats(projectC, closed)).toEqual({
      project_id: C,
      pending_count: 0,
      hitl_count: 0,
      ai_working_count: 0,
      highest_priority: null,
      nearest_deadline: null,
      done_count: 2, // cancelled is counted nowhere
      archived_count: 0,
    });
  });

  it("orders highest_priority by the postgres enum, not alphabetically", () => {
    const build = (...priorities: readonly ("urgent" | "high" | "medium" | "low")[]) =>
      priorities.map((priority, index) =>
        makeTask({ id: taskId(20 + index), project_id: C, priority }),
      );

    expect(computeProjectStats(projectC, build("low", "high", "medium")).highest_priority).toBe(
      "high",
    );
    expect(computeProjectStats(projectC, build("medium", "urgent")).highest_priority).toBe(
      "urgent",
    );
    expect(computeProjectStats(projectC, build("low")).highest_priority).toBe("low");
    // 'high' < 'low' < 'medium' < 'urgent' alphabetically — the enum order must win.
    expect(computeProjectStats(projectC, build("urgent", "low")).highest_priority).toBe("urgent");
  });

  it("skips null deadlines in nearest_deadline and keeps the row's own string", () => {
    const withDeadlines = [
      makeTask({ id: taskId(30), project_id: C }),
      makeTask({ id: taskId(31), project_id: C, deadline_at: "2026-12-01T08:30:00+00:00" }),
      makeTask({ id: taskId(32), project_id: C, deadline_at: "2026-12-02T08:30:00.000Z" }),
    ];

    expect(computeProjectStats(projectC, withDeadlines).nearest_deadline).toBe(
      "2026-12-01T08:30:00+00:00",
    );
  });

  it("excludes closed tasks from the nearest deadline even when they are overdue", () => {
    const overdueDone = [
      makeTask({
        id: taskId(40),
        project_id: C,
        status: "done",
        deadline_at: "2026-01-01T00:00:00.000Z",
      }),
      makeTask({ id: taskId(41), project_id: C, deadline_at: "2026-10-01T00:00:00.000Z" }),
    ];

    expect(computeProjectStats(projectC, overdueDone).nearest_deadline).toBe(
      "2026-10-01T00:00:00.000Z",
    );
  });

  it("counts ai_working_count on status+assignee only, with no HITL or priority influence", () => {
    const aiTasks = [
      makeTask({ id: taskId(50), project_id: C, status: "in_progress", assignee_type: "ai" }),
      makeTask({ id: taskId(51), project_id: C, status: "todo", assignee_type: "ai" }),
      makeTask({ id: taskId(52), project_id: C, status: "in_progress", assignee_type: "admin" }),
      makeTask({ id: taskId(53), project_id: C, status: "done", assignee_type: "ai" }),
      makeTask({
        id: taskId(54),
        project_id: C,
        status: "in_progress",
        assignee_type: "ai",
        is_ai_blocker: true,
      }),
    ];

    const stats = computeProjectStats(projectC, aiTasks);
    expect(stats.ai_working_count).toBe(2);
    // the HITL task is in_progress + ai, so it counts in both columns
    expect(stats.hitl_count).toBe(1);
    expect(stats.pending_count).toBe(4);
    expect(stats.done_count).toBe(1);
  });

  it("still rolls up archived projects — the view does not filter them", () => {
    const archived = makeProject({
      id: C,
      status: "archived",
      archived_at: "2026-09-15T00:00:00.000Z",
    });
    const archivedTasks = [makeTask({ id: taskId(60), project_id: C, priority: "high" })];

    expect(computeProjectStats(archived, archivedTasks).pending_count).toBe(1);
  });

  it("excludes archived tasks (archived_at is not null) from every live count, and tallies them in archived_count", () => {
    const rows = [
      makeTask({ id: taskId(70), project_id: C, status: "done", priority: "urgent" }),
      makeTask({
        id: taskId(71),
        project_id: C,
        status: "todo",
        priority: "urgent",
        is_ai_blocker: true,
        deadline_at: "2026-09-01T00:00:00.000Z",
        archived_at: "2026-09-16T00:00:00.000Z",
      }),
      makeTask({
        id: taskId(72),
        project_id: C,
        status: "in_progress",
        assignee_type: "ai",
        archived_at: "2026-09-16T00:00:00.000Z",
      }),
    ];

    expect(computeProjectStats(projectC, rows)).toEqual({
      project_id: C,
      pending_count: 0,
      hitl_count: 0,
      ai_working_count: 0,
      highest_priority: null,
      nearest_deadline: null,
      done_count: 1,
      archived_count: 2,
    });
  });
});

describe("computeAllStats", () => {
  it("returns one entry per project, including projects without tasks", () => {
    const stats = computeAllStats([projectA, projectB, projectC], tasks);

    expect(Object.keys(stats).sort()).toEqual([A, B, C].sort());
    expect(stats[A]).toEqual(EXPECTED_A);
    expect(stats[C]?.pending_count).toBe(0);
  });

  it("agrees with computeProjectStats for every project", () => {
    const stats = computeAllStats([projectA, projectB, projectC], tasks);

    for (const project of [projectA, projectB, projectC]) {
      expect(stats[project.id]).toEqual(computeProjectStats(project, tasks));
    }
  });

  it("returns an empty record for no projects, whatever the tasks are", () => {
    expect(computeAllStats([], tasks)).toEqual({});
  });
});
