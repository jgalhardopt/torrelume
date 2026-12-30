import { describe, expect, it } from "vitest";

import type { Tables } from "@/lib/db/types";

import {
  atlasVerdictJsonSchema,
  monitorResponseSchema,
  monitorWebhookBodySchema,
  taskRecordSchema,
  type TaskRecord,
} from "./monitor";

const TASK_ID = "77777777-7777-4777-8777-777777777777";

const record: TaskRecord = {
  id: TASK_ID,
  project_id: null,
  parent_task_id: null,
  title: "Pagamento falhou",
  description_md: "",
  status: "todo",
  priority: "urgent",
  is_ai_blocker: true,
  assignee_type: "ai",
  assignee_id: null,
  repo_id: null,
  created_by: null,
  edited_by: null,
  origin: "webhook",
  source: "hermes:dev",
  external_ref: null,
  idempotency_key: null,
  deadline_at: "2026-09-17 09:00:00+00",
  started_at: null,
  completed_at: null,
  sort_order: 0,
  metadata: {},
  result_md: null,
  archived_at: null,
  deleted_at: null,
  created_at: "2026-09-16 12:00:00+00",
  updated_at: "2026-09-16 12:00:00+00",
};

describe("taskRecordSchema", () => {
  it("parses a Postgres row, including its non-ISO timestamps", () => {
    const parsed = taskRecordSchema.parse(record);
    expect(parsed.deadline_at).toBe("2026-09-17 09:00:00+00");
  });

  it("stays assignable to the generated tasks row type", () => {
    const row: Tables<"tasks"> = taskRecordSchema.parse(record);
    expect(row.id).toBe(TASK_ID);
  });

  it("rejects a row with a status that is not a database enum", () => {
    expect(taskRecordSchema.safeParse({ ...record, status: "archived" }).success).toBe(false);
  });
});

describe("monitorWebhookBodySchema", () => {
  it("accepts an INSERT delivery", () => {
    const parsed = monitorWebhookBodySchema.parse({
      type: "INSERT",
      table: "tasks",
      record,
    });
    expect(parsed.type).toBe("INSERT");
  });

  it("accepts an UPDATE delivery with old_record", () => {
    expect(
      monitorWebhookBodySchema.safeParse({
        type: "UPDATE",
        table: "tasks",
        record,
        old_record: { ...record, status: "inbox" },
      }).success,
    ).toBe(true);
  });

  it("rejects DELETE and other tables", () => {
    expect(
      monitorWebhookBodySchema.safeParse({
        type: "DELETE",
        table: "tasks",
        record,
      }).success,
    ).toBe(false);
    expect(
      monitorWebhookBodySchema.safeParse({
        type: "INSERT",
        table: "approvals",
        record,
      }).success,
    ).toBe(false);
  });
});

describe("atlasVerdictJsonSchema", () => {
  it("accepts a well-formed LLM reply", () => {
    expect(
      atlasVerdictJsonSchema.parse({
        verdict: "critical",
        summary: "Pagamento Stripe falhou em produção",
        action: "Abrir o dashboard e reprocessar",
      }).verdict,
    ).toBe("critical");
  });

  it("rejects an unknown verdict and an over-long summary", () => {
    expect(
      atlasVerdictJsonSchema.safeParse({
        verdict: "panic",
        summary: "x",
        action: "",
      }).success,
    ).toBe(false);
    expect(
      atlasVerdictJsonSchema.safeParse({
        verdict: "notify",
        summary: "x".repeat(201),
        action: "",
      }).success,
    ).toBe(false);
  });
});

describe("monitorResponseSchema", () => {
  it("accepts a dispatched and a silent response", () => {
    expect(
      monitorResponseSchema.safeParse({
        verdict: "critical",
        notified: true,
        channel: "hermes",
      }).success,
    ).toBe(true);
    expect(
      monitorResponseSchema.safeParse({
        verdict: "ignore",
        notified: false,
        channel: null,
      }).success,
    ).toBe(true);
  });

  it("rejects an unknown channel", () => {
    expect(
      monitorResponseSchema.safeParse({
        verdict: "critical",
        notified: true,
        channel: "sms",
      }).success,
    ).toBe(false);
  });
});
