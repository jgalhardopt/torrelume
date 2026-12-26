import { describe, expect, it } from "vitest";

import {
  hasIngestTarget,
  ingestCreatedResponseSchema,
  ingestEnvelopeSchema,
  ingestReplayedResponseSchema,
  ingestResponseSchema,
  ingestUpdatedResponseSchema,
} from "./ingest";

const TASK_ID = "66666666-6666-4666-8666-666666666666";

describe("task.create", () => {
  it("accepts a minimal envelope and applies the documented defaults", () => {
    const parsed = ingestEnvelopeSchema.parse({
      type: "task.create",
      task: { title: "Deploy torrelume" },
    });

    expect(parsed).toEqual({
      type: "task.create",
      task: {
        title: "Deploy torrelume",
        description_md: "",
        priority: "medium",
        is_ai_blocker: false,
        metadata: {},
      },
    });
  });

  it("accepts a fully populated envelope", () => {
    const result = ingestEnvelopeSchema.safeParse({
      type: "task.create",
      idempotency_key: "make-run-0001",
      task: {
        title: "Ship the ledger",
        description_md: "## context",
        project: "studio-cloud",
        parent_task_id: TASK_ID,
        priority: "urgent",
        is_ai_blocker: true,
        assignee: "dev",
        deadline_at: "2026-09-18T09:00:00Z",
        external_ref: "kanban-42",
        metadata: { run: 7 },
      },
    });

    expect(result.success).toBe(true);
  });

  it("rejects an empty title", () => {
    expect(
      ingestEnvelopeSchema.safeParse({
        type: "task.create",
        task: { title: "" },
      }).success,
    ).toBe(false);
  });

  it("rejects a title over 200 chars and a short idempotency key", () => {
    expect(
      ingestEnvelopeSchema.safeParse({
        type: "task.create",
        task: { title: "x".repeat(201) },
      }).success,
    ).toBe(false);
    expect(
      ingestEnvelopeSchema.safeParse({
        type: "task.create",
        idempotency_key: "short",
        task: { title: "ok" },
      }).success,
    ).toBe(false);
  });
});

describe("task.update", () => {
  it("accepts a status patch with a nulled deadline", () => {
    const parsed = ingestEnvelopeSchema.parse({
      type: "task.update",
      task_id: TASK_ID,
      patch: { status: "done", result_md: "shipped", deadline_at: null },
    });

    expect(parsed.type).toBe("task.update");
  });

  it("rejects 'inbox', which the API may not set", () => {
    expect(
      ingestEnvelopeSchema.safeParse({
        type: "task.update",
        task_id: TASK_ID,
        patch: { status: "inbox" },
      }).success,
    ).toBe(false);
  });

  it("requires a target reference", () => {
    expect(hasIngestTarget({ task_id: TASK_ID })).toBe(true);
    expect(hasIngestTarget({ external_ref: "kanban-42" })).toBe(true);
    expect(hasIngestTarget({})).toBe(false);
  });
});

describe("approval.request", () => {
  it("defaults options, context and priority", () => {
    const parsed = ingestEnvelopeSchema.parse({
      type: "approval.request",
      task_id: TASK_ID,
      question: "Deploy to production now?",
    });

    expect(parsed).toMatchObject({
      options: ["approve", "reject"],
      context_md: "",
      priority: "high",
    });
  });

  it("rejects a non-urgent priority and more than six options", () => {
    expect(
      ingestEnvelopeSchema.safeParse({
        type: "approval.request",
        question: "?",
        priority: "low",
      }).success,
    ).toBe(false);
    expect(
      ingestEnvelopeSchema.safeParse({
        type: "approval.request",
        question: "?",
        options: ["a", "b", "c", "d", "e", "f", "g"],
      }).success,
    ).toBe(false);
  });
});

describe("note", () => {
  it("accepts a comment", () => {
    expect(
      ingestEnvelopeSchema.safeParse({
        type: "note",
        external_ref: "kanban-42",
        note_md: "worker restarted",
      }).success,
    ).toBe(true);
  });

  it("rejects an empty note", () => {
    expect(
      ingestEnvelopeSchema.safeParse({
        type: "note",
        task_id: TASK_ID,
        note_md: "",
      }).success,
    ).toBe(false);
  });
});

describe("envelope discrimination", () => {
  it("rejects an unknown type", () => {
    expect(ingestEnvelopeSchema.safeParse({ type: "task.delete", task_id: TASK_ID }).success).toBe(
      false,
    );
  });
});

describe("responses", () => {
  it("accepts the 201, 200 and replay shapes", () => {
    expect(
      ingestCreatedResponseSchema.safeParse({
        task_id: TASK_ID,
        approval_id: TASK_ID,
      }).success,
    ).toBe(true);
    expect(ingestUpdatedResponseSchema.safeParse({ task_id: TASK_ID }).success).toBe(true);
    expect(
      ingestReplayedResponseSchema.safeParse({
        task_id: TASK_ID,
        replayed: true,
      }).success,
    ).toBe(true);
    expect(ingestResponseSchema.safeParse({ task_id: TASK_ID, replayed: true }).success).toBe(true);
  });

  it("rejects replayed: false and a non-uuid task id", () => {
    expect(
      ingestReplayedResponseSchema.safeParse({
        task_id: TASK_ID,
        replayed: false,
      }).success,
    ).toBe(false);
    expect(ingestUpdatedResponseSchema.safeParse({ task_id: "42" }).success).toBe(false);
  });
});
