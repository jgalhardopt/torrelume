import { describe, expect, it } from "vitest";

import {
  HERMES_SCRIPT_IGNORED,
  atlasAlertPayloadSchema,
  delegationErrorSchema,
  hermesKanbanPayloadSchema,
  hermesWebhookResponseSchema,
} from "./hermes";

const TASK_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const callback = {
  ingest_url: "https://app.example.com/api/webhooks/ingest",
};
const project = {
  slug: "torrelume",
  name: "torrelume.example",
  context_md: "central intelligence",
  goals_md: "ship v1",
};

describe("torrelume-kanban payload", () => {
  it("accepts the documented create body", () => {
    const parsed = hermesKanbanPayloadSchema.parse({
      action: "create",
      task_id: TASK_ID,
      title: "Ship the ledger",
      description_md: "brief",
      priority: "high",
      deadline_at: null,
      project,
      assignee_profile: "dev",
      max_runtime: "2h",
      skills: ["torrelume"],
      external_ref: null,
      answer_md: null,
      callback,
    });

    expect(parsed.action).toBe("create");
    expect(parsed.skills).toEqual(["torrelume"]);
  });

  it("defaults skills and external_ref on create", () => {
    const parsed = hermesKanbanPayloadSchema.parse({
      action: "create",
      task_id: TASK_ID,
      title: "Ship",
      priority: "medium",
      project: null,
      assignee_profile: "dev",
      callback,
    });

    expect(parsed).toMatchObject({
      skills: ["torrelume"],
      external_ref: null,
      description_md: "",
    });
  });

  it("rejects a create without an assignee profile or title", () => {
    expect(
      hermesKanbanPayloadSchema.safeParse({
        action: "create",
        task_id: TASK_ID,
        priority: "medium",
        project: null,
        assignee_profile: "dev",
        callback,
      }).success,
    ).toBe(false);
    expect(
      hermesKanbanPayloadSchema.safeParse({
        action: "create",
        task_id: TASK_ID,
        title: "Ship",
        priority: "medium",
        project: null,
        callback,
      }).success,
    ).toBe(false);
  });

  it("requires external_ref and answer_md on unblock", () => {
    expect(
      hermesKanbanPayloadSchema.safeParse({
        action: "unblock",
        task_id: TASK_ID,
        external_ref: "kanban-42",
        answer_md: "sim, avança",
        callback,
      }).success,
    ).toBe(true);
    expect(
      hermesKanbanPayloadSchema.safeParse({
        action: "unblock",
        task_id: TASK_ID,
        answer_md: "sim",
        callback,
      }).success,
    ).toBe(false);
  });

  it("requires external_ref and note_md on comment", () => {
    expect(
      hermesKanbanPayloadSchema.safeParse({
        action: "comment",
        task_id: TASK_ID,
        external_ref: "kanban-42",
        note_md: "worker restarted",
        callback,
      }).success,
    ).toBe(true);
    expect(
      hermesKanbanPayloadSchema.safeParse({
        action: "comment",
        task_id: TASK_ID,
        external_ref: "kanban-42",
        callback,
      }).success,
    ).toBe(false);
  });

  it("accepts cancel with a default reason", () => {
    const parsed = hermesKanbanPayloadSchema.parse({
      action: "cancel",
      task_id: TASK_ID,
      external_ref: "kanban-42",
      callback,
    });
    expect(parsed).toMatchObject({ reason: "cancelled from torrelume" });
  });

  it("rejects an unknown action and a missing callback", () => {
    expect(
      hermesKanbanPayloadSchema.safeParse({
        action: "archive",
        task_id: TASK_ID,
        callback,
      }).success,
    ).toBe(false);
    expect(
      hermesKanbanPayloadSchema.safeParse({
        action: "cancel",
        task_id: TASK_ID,
        external_ref: "kanban-42",
      }).success,
    ).toBe(false);
  });
});

describe("atlas-alert payload", () => {
  const alert = {
    task_id: TASK_ID,
    title: "Pagamento falhou",
    summary: "Stripe devolveu 402 em produção",
    action: "Reprocessar no dashboard",
    priority: "urgent",
    is_ai_blocker: true,
    project: "torrelume.example",
    deadline_at: "2026-09-17T09:00:00Z",
    url: "https://app.example.com/task/dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  };

  it("accepts the documented alert body", () => {
    expect(atlasAlertPayloadSchema.safeParse(alert).success).toBe(true);
  });

  it("accepts null project, action and deadline", () => {
    expect(
      atlasAlertPayloadSchema.safeParse({
        ...alert,
        project: null,
        action: null,
        deadline_at: null,
      }).success,
    ).toBe(true);
  });

  it("rejects a non-url and an over-long summary", () => {
    expect(atlasAlertPayloadSchema.safeParse({ ...alert, url: "/task/1" }).success).toBe(false);
    expect(atlasAlertPayloadSchema.safeParse({ ...alert, summary: "x".repeat(201) }).success).toBe(
      false,
    );
  });
});

describe("hermes responses", () => {
  it("accepts the silent script response", () => {
    expect(hermesWebhookResponseSchema.parse(HERMES_SCRIPT_IGNORED)).toEqual({
      status: "ignored",
      reason: "script",
    });
  });

  it("rejects a response without a status", () => {
    expect(hermesWebhookResponseSchema.safeParse({ reason: "script" }).success).toBe(false);
  });
});

describe("delegationErrorSchema", () => {
  it("accepts what gets written to tasks.metadata", () => {
    expect(
      delegationErrorSchema.safeParse({
        delegation_error: {
          at: "2026-09-16T12:00:00Z",
          action: "create",
          status: 502,
          message: "bad gateway",
        },
      }).success,
    ).toBe(true);
  });

  it("rejects an unknown action", () => {
    expect(
      delegationErrorSchema.safeParse({
        delegation_error: {
          at: "2026-09-16T12:00:00Z",
          action: "archive",
          status: null,
          message: "",
        },
      }).success,
    ).toBe(false);
  });
});
