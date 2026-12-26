import { describe, expect, it } from "vitest";

import {
  computeAnalytics,
  type AnalyticsAgent,
  type AnalyticsApproval,
  type AnalyticsTask,
} from "./compute";

const agent = (id: string, name: string, kind = "ai"): AnalyticsAgent => ({ id, name, kind });

function task(over: Partial<AnalyticsTask> = {}): AnalyticsTask {
  return {
    id: "t",
    assignee_id: null,
    status: "todo",
    created_at: "2026-09-01T00:00:00.000Z",
    completed_at: null,
    archived_at: null,
    deleted_at: null,
    is_ai_blocker: false,
    ...over,
  };
}

describe("computeAnalytics", () => {
  it("counts open/done/hitl and hides archived/deleted rows from the live numbers", () => {
    const report = computeAnalytics(
      [
        task({ id: "1", status: "todo" }),
        task({ id: "2", status: "in_progress", is_ai_blocker: true }),
        task({ id: "3", status: "done", completed_at: "2026-09-01T10:00:00.000Z" }),
        task({ id: "4", status: "todo", archived_at: "2026-09-10T00:00:00.000Z" }),
        task({ id: "5", status: "todo", deleted_at: "2026-09-10T00:00:00.000Z" }),
      ],
      [],
      [],
      [],
    );

    expect(report.totals).toEqual({ open: 2, done: 1, hitl: 1, archived: 1, deleted: 1 });
  });

  it("computes the median cycle time over done tasks", () => {
    const report = computeAnalytics(
      [
        task({ id: "1", status: "done", completed_at: "2026-09-01T02:00:00.000Z" }),
        task({ id: "2", status: "done", completed_at: "2026-09-01T10:00:00.000Z" }),
        task({
          id: "3",
          status: "done",
          created_at: "2026-09-01T00:00:00.000Z",
          completed_at: "2026-09-01T06:00:00.000Z",
        }),
      ],
      [],
      [],
      [],
    );

    expect(report.cycle.count).toBe(3);
    expect(report.cycle.medianHours).toBe(6);
  });

  it("groups open/done/blocked per agent, including the unassigned bucket", () => {
    const report = computeAnalytics(
      [
        task({ id: "1", assignee_id: "a1", status: "in_progress" }),
        task({ id: "2", assignee_id: "a1", status: "blocked" }),
        task({
          id: "3",
          assignee_id: "a1",
          status: "done",
          completed_at: "2026-09-01T01:00:00.000Z",
        }),
        task({ id: "4", assignee_id: null, status: "inbox" }),
      ],
      [agent("a1", "dev")],
      [],
      [],
    );

    const dev = report.agents.find((entry) => entry.id === "a1");
    expect(dev).toMatchObject({ name: "dev", open: 2, done: 1, blocked: 1 });
    expect(report.agents.find((entry) => entry.id === null)?.name).toBe("Sem executor");
  });

  it("summarises approvals and Atlas decisions", () => {
    const approvals: AnalyticsApproval[] = [
      { decision: "pending", decided_at: null },
      { decision: "approved", decided_at: "2026-09-01T00:00:00.000Z" },
      { decision: "rejected", decided_at: "2026-09-01T00:00:00.000Z" },
      { decision: "answered", decided_at: "2026-09-01T00:00:00.000Z" },
    ];
    const report = computeAnalytics([], [], approvals, [
      { verdict: "notify", created_at: "2026-09-01T00:00:00.000Z" },
      { verdict: "ignore", created_at: "2026-09-01T00:00:00.000Z" },
      { verdict: "ignore", created_at: "2026-09-01T00:00:00.000Z" },
      { verdict: "critical", created_at: "2026-09-01T00:00:00.000Z" },
    ]);

    expect(report.approvals).toEqual({ pending: 1, approved: 1, rejected: 1, answered: 1 });
    expect(report.decisions).toEqual({ total: 4, notify: 1, ignore: 2, critical: 1 });
  });
});
