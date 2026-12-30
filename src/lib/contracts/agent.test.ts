import { describe, expect, it } from "vitest";

import {
  agentApproveRequestSchema,
  agentCommentRequestSchema,
  agentExternalRefRequestSchema,
  agentStatusRequestSchema,
  agentTaskDetailResponseSchema,
  agentTaskListQuerySchema,
  agentTaskListResponseSchema,
  briefingResponseSchema,
  healthResponseSchema,
  taskSummarySchema,
  type TaskSummary,
} from "./agent";

const TASK_ID = "88888888-8888-4888-8888-888888888888";
const PROJECT_ID = "99999999-9999-4999-8999-999999999999";
const APPROVAL_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const summary: TaskSummary = {
  id: TASK_ID,
  title: "Rever contrato",
  status: "blocked",
  priority: "urgent",
  is_ai_blocker: true,
  deadline_at: "2026-09-17T09:00:00Z",
  assignee: "dev",
  project: { id: PROJECT_ID, slug: "torrelume", name: "torrelume.example" },
  external_ref: "kanban-42",
  colleague_text: false,
  updated_at: "2026-09-16T12:00:00Z",
};

describe("taskSummarySchema", () => {
  it("accepts a task with no project and no assignee", () => {
    expect(
      taskSummarySchema.safeParse({
        ...summary,
        project: null,
        assignee: null,
        deadline_at: null,
        external_ref: null,
      }).success,
    ).toBe(true);
  });

  it("rejects a missing is_ai_blocker flag", () => {
    const withoutFlag: Record<string, unknown> = { ...summary };
    delete withoutFlag.is_ai_blocker;
    expect(taskSummarySchema.safeParse(withoutFlag).success).toBe(false);
  });
});

describe("agentTaskListQuerySchema", () => {
  it("coerces the query string and defaults the limit", () => {
    const parsed = agentTaskListQuerySchema.parse({
      status: "in_progress",
      hitl: "1",
      limit: "25",
    });

    expect(parsed).toEqual({ status: "in_progress", hitl: true, limit: 25 });
  });

  it("defaults limit to 50 when absent", () => {
    expect(agentTaskListQuerySchema.parse({}).limit).toBe(50);
  });

  it("rejects a limit over the cap and a bad status", () => {
    expect(agentTaskListQuerySchema.safeParse({ limit: "500" }).success).toBe(false);
    expect(agentTaskListQuerySchema.safeParse({ status: "nope" }).success).toBe(false);
  });
});

describe("agentTaskListResponseSchema", () => {
  it("accepts a list payload", () => {
    expect(agentTaskListResponseSchema.safeParse({ tasks: [summary], count: 1 }).success).toBe(
      true,
    );
  });

  it("rejects a negative count", () => {
    expect(agentTaskListResponseSchema.safeParse({ tasks: [], count: -1 }).success).toBe(false);
  });
});

describe("agentTaskDetailResponseSchema", () => {
  const sampleEvent = {
    id: 1,
    task_id: TASK_ID,
    type: "comment",
    actor: "hermes:dev",
    payload: { note_md: "started" },
    created_at: "2026-09-16T11:00:00Z",
  };
  const detail = {
    task: {
      ...summary,
      description_md: "brief",
      result_md: null,
      created_at: "2026-09-15T08:00:00Z",
    },
    project: {
      id: PROJECT_ID,
      slug: "torrelume",
      name: "torrelume.example",
      context_md: "central intelligence",
      goals_md: "ship v1",
    },
    subtasks: [],
    events: [sampleEvent],
    pending_approvals: [
      {
        id: APPROVAL_ID,
        task_id: TASK_ID,
        question: "Deploy?",
        options: ["approve", "reject"],
        decision: "pending",
        answer_md: null,
        created_at: "2026-09-16T11:30:00Z",
      },
    ],
  };

  it("accepts a detail payload with project context", () => {
    expect(agentTaskDetailResponseSchema.safeParse(detail).success).toBe(true);
  });

  it("rejects more than 20 events", () => {
    const events = Array.from({ length: 21 }, (_unused, index) => ({
      ...sampleEvent,
      id: index,
    }));
    expect(agentTaskDetailResponseSchema.safeParse({ ...detail, events }).success).toBe(false);
  });
});

describe("briefingResponseSchema", () => {
  const briefing = {
    generated_at: "2026-09-16T08:00:00Z",
    approvals: [
      {
        id: APPROVAL_ID,
        task_id: TASK_ID,
        question: "Deploy?",
        options: ["approve", "reject"],
        decision: "pending",
        answer_md: null,
        created_at: "2026-09-16T07:00:00Z",
        task: summary,
      },
    ],
    urgent_tasks: [summary],
    due_soon: [summary],
    notifications: [
      {
        decision_id: APPROVAL_ID,
        task_id: TASK_ID,
        verdict: "notify",
        summary: "Cliente à espera",
        action: null,
        created_at: "2026-09-16T07:30:00Z",
      },
    ],
    projects: [
      { id: PROJECT_ID, slug: "torrelume", name: "torrelume.example", pending: 4, hitl: 1 },
    ],
  };

  it("accepts a full briefing", () => {
    expect(briefingResponseSchema.safeParse(briefing).success).toBe(true);
  });

  it("rejects a briefing with a non-ISO generated_at", () => {
    expect(
      briefingResponseSchema.safeParse({
        ...briefing,
        generated_at: "16/09/2026",
      }).success,
    ).toBe(false);
  });
});

describe("write endpoints", () => {
  it("accepts the documented approve, comment, status and external-ref bodies", () => {
    expect(
      agentApproveRequestSchema.safeParse({
        approval_id: APPROVAL_ID,
        decision: "answered",
        answer_md: "sim, avança",
      }).success,
    ).toBe(true);
    expect(agentCommentRequestSchema.safeParse({ note_md: "a" }).success).toBe(true);
    expect(agentStatusRequestSchema.safeParse({ status: "review" }).success).toBe(true);
    expect(agentExternalRefRequestSchema.safeParse({ external_ref: "kanban-42" }).success).toBe(
      true,
    );
  });

  it("rejects a 'pending' decision, an empty note, 'inbox' and an empty ref", () => {
    expect(
      agentApproveRequestSchema.safeParse({
        approval_id: APPROVAL_ID,
        decision: "pending",
      }).success,
    ).toBe(false);
    expect(agentCommentRequestSchema.safeParse({ note_md: "" }).success).toBe(false);
    expect(agentStatusRequestSchema.safeParse({ status: "inbox" }).success).toBe(false);
    expect(agentExternalRefRequestSchema.safeParse({ external_ref: "" }).success).toBe(false);
  });
});

describe("healthResponseSchema", () => {
  it("accepts a healthy probe and defaults checks", () => {
    const parsed = healthResponseSchema.parse({
      status: "ok",
      time: "2026-09-16T12:00:00Z",
    });
    expect(parsed.checks).toEqual([]);
  });

  it("rejects an unknown status", () => {
    expect(
      healthResponseSchema.safeParse({
        status: "down",
        time: "2026-09-16T12:00:00Z",
      }).success,
    ).toBe(false);
  });
});
