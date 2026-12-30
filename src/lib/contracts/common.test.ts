import { describe, expect, it } from "vitest";

import { Constants, type Enums } from "@/lib/db/types";

import {
  MAX_BODY_BYTES,
  RATE_LIMITS,
  agentScopeSchema,
  apiScopeSchema,
  approvalPrioritySchema,
  atlasScopeValues,
  atlasVerdictSchema,
  errorEnvelopeSchema,
  isoDatetimeSchema,
  shareScopeSchema,
  taskPrioritySchema,
  taskStatusSchema,
  writableTaskStatusSchema,
  type TaskStatus,
} from "./common";

describe("enum schemas", () => {
  it("track the database enums exactly", () => {
    expect(taskStatusSchema.options).toEqual([...Constants.public.Enums.task_status]);
    expect(taskPrioritySchema.options).toEqual([...Constants.public.Enums.task_priority]);
    expect(atlasVerdictSchema.options).toEqual([...Constants.public.Enums.atlas_verdict]);
    expect(shareScopeSchema.options).toEqual([...Constants.public.Enums.share_scope]);
  });

  it("infers the same union as the generated DB types", () => {
    const status: Enums<"task_status"> = taskStatusSchema.parse("in_progress");
    const roundTrip: TaskStatus = status;
    expect(roundTrip).toBe("in_progress");
  });

  it("rejects a value that is not in the database enum", () => {
    expect(taskStatusSchema.safeParse("archived").success).toBe(false);
    expect(taskPrioritySchema.safeParse("critical").success).toBe(false);
  });
});

describe("writable status subset", () => {
  it("accepts every status an API caller may set", () => {
    for (const status of writableTaskStatusSchema.options) {
      expect(writableTaskStatusSchema.safeParse(status).success).toBe(true);
    }
  });

  it("refuses 'inbox', which only torrelume assigns", () => {
    expect(taskStatusSchema.safeParse("inbox").success).toBe(true);
    expect(writableTaskStatusSchema.safeParse("inbox").success).toBe(false);
  });
});

describe("approval priority", () => {
  it("is limited to urgent and high", () => {
    expect(approvalPrioritySchema.options).toEqual(["urgent", "high"]);
    expect(approvalPrioritySchema.safeParse("low").success).toBe(false);
  });
});

describe("api scopes", () => {
  it("matches docs/02 §1.2", () => {
    expect(apiScopeSchema.options).toEqual([
      "ingest",
      "agent:read",
      "agent:act",
      "approvals:decide",
      "tasks:any",
    ]);
    expect(apiScopeSchema.safeParse("admin").success).toBe(false);
  });

  // ADR-0027 A3 — Atlas-only scopes are recognised on a verified key but are not in the
  // list Definições offers (only a trigger-guarded grant puts them on Atlas's key).
  it("knows Atlas's own scopes apart from the creatable ones", () => {
    expect(atlasScopeValues).toEqual([
      "contacts:read",
      "interactions:write",
      "contacts:write",
      "money:read",
    ]);
    expect(agentScopeSchema.options).toEqual([
      "ingest",
      "agent:read",
      "agent:act",
      "approvals:decide",
      "tasks:any",
      "contacts:read",
      "interactions:write",
      "contacts:write",
      "money:read",
    ]);
    expect(apiScopeSchema.safeParse("contacts:read").success).toBe(false);
    expect(apiScopeSchema.safeParse("money:read").success).toBe(false);
    // ADR-0027 A5 — the write scope is Atlas-only too, never offered by Definições.
    expect(apiScopeSchema.safeParse("contacts:write").success).toBe(false);
    expect(agentScopeSchema.safeParse("mail:read").success).toBe(false);
  });
});

describe("constants", () => {
  it("caps bodies at 64 KB", () => {
    expect(MAX_BODY_BYTES).toBe(65_536);
  });

  it("records the documented rate limits", () => {
    expect(RATE_LIMITS).toEqual({
      hermesRoutePerMinute: 30,
      sharePerMinutePerIp: 60,
    });
  });
});

describe("isoDatetimeSchema", () => {
  it("accepts UTC and offset timestamps", () => {
    expect(isoDatetimeSchema.safeParse("2026-09-16T12:00:00Z").success).toBe(true);
    expect(isoDatetimeSchema.safeParse("2026-09-16T13:00:00+01:00").success).toBe(true);
  });

  it("rejects a date without a time", () => {
    expect(isoDatetimeSchema.safeParse("2026-09-16").success).toBe(false);
  });
});

describe("errorEnvelopeSchema", () => {
  it("accepts the documented shape", () => {
    expect(
      errorEnvelopeSchema.safeParse({
        error: { code: "unauthorized", message: "Missing credentials" },
      }).success,
    ).toBe(true);
  });

  it("rejects an envelope without a code", () => {
    expect(errorEnvelopeSchema.safeParse({ error: { message: "boom" } }).success).toBe(false);
  });
});
