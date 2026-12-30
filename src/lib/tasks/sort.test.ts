import { describe, expect, it } from "vitest";
import {
  parseTaskSortMode,
  PRIORITY_RANK,
  sortByAbsoluteUrgency,
  sortTasks,
  urgencyScore,
  type TaskRow,
} from "./sort";

const NOW = new Date("2026-06-15T12:00:00.000Z");

let seq = 0;
function task(overrides: Partial<TaskRow> = {}): TaskRow {
  seq += 1;
  return {
    id: `task-${seq}`,
    project_id: null,
    parent_task_id: null,
    title: `Task ${seq}`,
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
    created_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("sortByAbsoluteUrgency", () => {
  it("puts HITL (is_ai_blocker) tasks before non-HITL tasks regardless of priority", () => {
    const low = task({ id: "low-hitl", priority: "low", is_ai_blocker: true });
    const urgent = task({ id: "urgent-plain", priority: "urgent", is_ai_blocker: false });

    expect(sortByAbsoluteUrgency([urgent, low]).map((t) => t.id)).toEqual([
      "low-hitl",
      "urgent-plain",
    ]);
  });

  it("orders by priority rank (urgent > high > medium > low) when HITL is tied", () => {
    const low = task({ id: "low", priority: "low" });
    const urgent = task({ id: "urgent", priority: "urgent" });
    const medium = task({ id: "medium", priority: "medium" });
    const high = task({ id: "high", priority: "high" });

    expect(sortByAbsoluteUrgency([low, medium, high, urgent]).map((t) => t.id)).toEqual([
      "urgent",
      "high",
      "medium",
      "low",
    ]);
  });

  it("breaks priority ties by deadline proximity, soonest first", () => {
    const far = task({ id: "far", priority: "high", deadline_at: "2026-07-01T00:00:00.000Z" });
    const near = task({ id: "near", priority: "high", deadline_at: "2026-06-16T00:00:00.000Z" });
    const noDeadline = task({ id: "none", priority: "high", deadline_at: null });

    expect(sortByAbsoluteUrgency([noDeadline, far, near]).map((t) => t.id)).toEqual([
      "near",
      "far",
      "none",
    ]);
  });

  it("breaks deadline ties by created_at ascending (older first)", () => {
    const newer = task({
      id: "newer",
      priority: "medium",
      deadline_at: "2026-06-20T00:00:00.000Z",
      created_at: "2026-06-10T00:00:00.000Z",
    });
    const older = task({
      id: "older",
      priority: "medium",
      deadline_at: "2026-06-20T00:00:00.000Z",
      created_at: "2026-06-05T00:00:00.000Z",
    });

    expect(sortByAbsoluteUrgency([newer, older]).map((t) => t.id)).toEqual(["older", "newer"]);
  });

  it("is stable for fully-tied tasks (keeps original relative order)", () => {
    const a = task({ id: "a", priority: "medium", created_at: "2026-06-01T00:00:00.000Z" });
    const b = task({ id: "b", priority: "medium", created_at: "2026-06-01T00:00:00.000Z" });
    const c = task({ id: "c", priority: "medium", created_at: "2026-06-01T00:00:00.000Z" });

    expect(sortByAbsoluteUrgency([a, b, c]).map((t) => t.id)).toEqual(["a", "b", "c"]);
  });

  it("is pure: does not mutate the input array", () => {
    const a = task({ id: "a", priority: "low" });
    const b = task({ id: "b", priority: "urgent" });
    const input = [a, b];

    const result = sortByAbsoluteUrgency(input);

    expect(input).toEqual([a, b]); // untouched
    expect(result).not.toBe(input); // new array
    expect(result.map((t) => t.id)).toEqual(["b", "a"]);
  });

  it("applies the full HITL > priority > deadline > created_at chain together", () => {
    const hitlLow = task({
      id: "hitl-low",
      priority: "low",
      is_ai_blocker: true,
      deadline_at: null,
    });
    const urgentSoon = task({
      id: "urgent-soon",
      priority: "urgent",
      deadline_at: "2026-06-16T00:00:00.000Z",
    });
    const urgentLater = task({
      id: "urgent-later",
      priority: "urgent",
      deadline_at: "2026-06-25T00:00:00.000Z",
    });
    const highOlder = task({
      id: "high-older",
      priority: "high",
      deadline_at: "2026-06-20T00:00:00.000Z",
      created_at: "2026-05-01T00:00:00.000Z",
    });
    const highNewer = task({
      id: "high-newer",
      priority: "high",
      deadline_at: "2026-06-20T00:00:00.000Z",
      created_at: "2026-05-15T00:00:00.000Z",
    });

    const result = sortByAbsoluteUrgency([highNewer, urgentLater, hitlLow, highOlder, urgentSoon]);

    expect(result.map((t) => t.id)).toEqual([
      "hitl-low",
      "urgent-soon",
      "urgent-later",
      "high-older",
      "high-newer",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* User-selectable display orders                                    */
/* -------------------------------------------------------------------------- */

describe("parseTaskSortMode", () => {
  it("accepts every known mode", () => {
    for (const mode of ["urgency", "title", "created", "updated", "deadline"] as const) {
      expect(parseTaskSortMode(mode)).toBe(mode);
    }
  });

  it("falls back to urgency for null or garbage", () => {
    expect(parseTaskSortMode(null)).toBe("urgency");
    expect(parseTaskSortMode("nonsense")).toBe("urgency");
    expect(parseTaskSortMode("")).toBe("urgency");
  });
});

describe("sortTasks", () => {
  it("defaults to the absolute-urgency contract order", () => {
    const a = task({ id: "a", priority: "low" });
    const b = task({ id: "b", priority: "urgent" });

    expect(sortTasks([a, b]).map((t) => t.id)).toEqual(
      sortByAbsoluteUrgency([a, b]).map((t) => t.id),
    );
    expect(sortTasks([a, b], "urgency").map((t) => t.id)).toEqual(["b", "a"]);
  });

  it("sorts by title A→Z, case- and accent-insensitive (pt-PT collation)", () => {
    const banana = task({ id: "banana", title: "banana" });
    const apple = task({ id: "apple", title: "Apple" });
    const arvore = task({ id: "arvore", title: "árvore" });

    expect(sortTasks([banana, apple, arvore], "title").map((t) => t.id)).toEqual([
      "apple",
      "arvore",
      "banana",
    ]);
  });

  it("sorts numeric title fragments as numbers, not as strings", () => {
    const ten = task({ id: "ten", title: "Passo 10" });
    const two = task({ id: "two", title: "Passo 2" });

    expect(sortTasks([ten, two], "title").map((t) => t.id)).toEqual(["two", "ten"]);
  });

  it("breaks title ties by created_at ascending", () => {
    const newer = task({ id: "newer", title: "same", created_at: "2026-06-10T00:00:00.000Z" });
    const older = task({ id: "older", title: "Same", created_at: "2026-06-05T00:00:00.000Z" });

    expect(sortTasks([newer, older], "title").map((t) => t.id)).toEqual(["older", "newer"]);
  });

  it("sorts by created_at newest first", () => {
    const older = task({ id: "older", created_at: "2026-06-01T00:00:00.000Z" });
    const newer = task({ id: "newer", created_at: "2026-06-10T00:00:00.000Z" });

    expect(sortTasks([older, newer], "created").map((t) => t.id)).toEqual(["newer", "older"]);
  });

  it("sorts by updated_at newest first", () => {
    const stale = task({ id: "stale", updated_at: "2026-06-01T00:00:00.000Z" });
    const fresh = task({ id: "fresh", updated_at: "2026-06-10T00:00:00.000Z" });

    expect(sortTasks([stale, fresh], "updated").map((t) => t.id)).toEqual(["fresh", "stale"]);
  });

  it("breaks date ties by title so equal timestamps stay deterministic", () => {
    const b = task({ id: "b", title: "Beta", created_at: "2026-06-01T00:00:00.000Z" });
    const a = task({ id: "a", title: "Alfa", created_at: "2026-06-01T00:00:00.000Z" });

    expect(sortTasks([b, a], "created").map((t) => t.id)).toEqual(["a", "b"]);
  });

  it("sorts by deadline soonest first, no-deadline last", () => {
    const far = task({ id: "far", deadline_at: "2026-07-01T00:00:00.000Z" });
    const near = task({ id: "near", deadline_at: "2026-06-16T00:00:00.000Z" });
    const none = task({ id: "none", deadline_at: null });

    expect(sortTasks([none, far, near], "deadline").map((t) => t.id)).toEqual([
      "near",
      "far",
      "none",
    ]);
  });

  it("is pure: does not mutate the input array", () => {
    const a = task({ id: "a", title: "aaa" });
    const b = task({ id: "b", title: "bbb" });
    const input = [b, a];

    const result = sortTasks(input, "title");

    expect(input).toEqual([b, a]);
    expect(result).not.toBe(input);
    expect(result.map((t) => t.id)).toEqual(["a", "b"]);
  });
});

describe("urgencyScore", () => {
  it("scores HITL above urgent-but-not-HITL", () => {
    const hitl = task({ priority: "low", is_ai_blocker: true });
    const urgent = task({ priority: "urgent", is_ai_blocker: false });

    expect(urgencyScore(hitl, NOW)).toBeGreaterThan(urgencyScore(urgent, NOW));
  });

  it("increases as priority rank becomes more urgent", () => {
    for (let rank = 0; rank < 3; rank += 1) {
      const priorities = Object.keys(PRIORITY_RANK) as TaskRow["priority"][];
      const more = task({ priority: priorities[rank] });
      const less = task({ priority: priorities[rank + 1] });
      expect(urgencyScore(more, NOW)).toBeGreaterThanOrEqual(urgencyScore(less, NOW));
    }
  });

  it("scores an overdue deadline at least as high as a far-future one", () => {
    const overdue = task({ deadline_at: "2026-06-01T00:00:00.000Z" });
    const farFuture = task({ deadline_at: "2027-06-01T00:00:00.000Z" });

    expect(urgencyScore(overdue, NOW)).toBeGreaterThan(urgencyScore(farFuture, NOW));
  });
});
