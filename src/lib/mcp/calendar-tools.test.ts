/**
 * @vitest-environment node
 *
 * The calendar MCP tools end to end through `handleMcpPost` (ADR-0023 D5/D7, docs/02 §7
 * addendum): the capability gate, the mandate boundary, idempotency, the audit row each call
 * leaves, and the snake_case invite. The real calendar service runs over the in-memory
 * `calendar_events`; the mailer is a fake. No database, no SMTP.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CalendarEventRow, InviteSendResult } from "@/lib/calendar/mail";
import {
  cancelEvent,
  createEvent,
  getEvent,
  listEvents,
  updateEvent,
  type CalendarDeps,
} from "@/lib/calendar/service";
import type { MandateCapability } from "@/lib/contracts/mandate";
import { generateApiKey } from "@/lib/crypto/tokens";
import { hashApiKey } from "@/lib/crypto/hash";
import { createRateLimiter } from "@/lib/ratelimit";
import { calendarRow, fakeCalendarDb } from "@/test/calendar-fake-db";

import { idempotentEventId, type McpCalendar } from "./calendar-tools";
import { createMcpGuardState } from "./guard";
import { RPC_ERROR } from "./protocol";
import type { McpAuditArgs, McpSession } from "./rpc";
import { handleMcpPost, type McpDeps } from "./server";

const KEY = generateApiKey();
const KEY_HASH = hashApiKey(KEY);
const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";
const TASK_A = "33333333-3333-4333-8333-333333333333";
const TASK_B = "33333333-3333-4333-8333-333333333334";
const MANDATE = "55555555-5555-4555-8555-555555555555";
const EVENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const NOW = new Date("2026-12-07T12:00:00.000Z");

const CAL_CAPS: MandateCapability[] = ["calendar.read", "calendar.write"];

let rows: CalendarEventRow[];
let audits: McpAuditArgs[];
let failAudit: boolean;
let capabilities: MandateCapability[];
let agentSlug: string;
let send: ReturnType<
  typeof vi.fn<(e: CalendarEventRow, m: "REQUEST" | "CANCEL") => Promise<InviteSendResult>>
>;
let deps: McpDeps;

function session(): McpSession {
  return {
    keyPrefix: KEY.slice(0, 8),
    mandateId: MANDATE,
    agentId: "66666666-6666-4666-8666-666666666666",
    agentSlug,
    role: "assistant",
    capabilities,
    expiresAt: "2026-12-13T00:00:00.000Z",
    projects: [{ id: PROJECT_A, slug: "torrelume", name: "torrelume" }],
  };
}

function calendarOver(service: Partial<CalendarDeps>): McpCalendar {
  return {
    list: (q) => listEvents(q, service),
    get: (id) => getEvent(id, service),
    create: (input, actor, options) => createEvent(input, actor, service, options),
    update: (id, patch, actor) => updateEvent(id, patch, actor, service),
    cancel: (id, actor) => cancelEvent(id, actor, service),
    taskProject: async (id) => ({ [TASK_A]: PROJECT_A, [TASK_B]: PROJECT_B })[id] ?? null,
  };
}

beforeEach(() => {
  rows = [];
  audits = [];
  failAudit = false;
  capabilities = [...CAL_CAPS];
  agentSlug = "atlas";
  send = vi.fn(async (_e, method) => ({
    ok: true as const,
    method,
    messageId: `<m${send.mock.calls.length}@example.com>`,
  }));
  const service = { db: fakeCalendarDb(rows).db, send, now: () => NOW };
  deps = {
    rpc: {
      session: async (args) =>
        args.keyHash === KEY_HASH
          ? { ok: true, session: session() }
          : { ok: false, reason: "unknown_key" },
      call: async () => {
        throw new Error("calendar tools never call an RPC");
      },
      shownAmounts: async () => [],
      audit: async (args) => {
        if (failAudit) throw new Error("db down");
        audits.push(args);
      },
    },
    limiter: createRateLimiter(() => 1_000_000),
    guard: createMcpGuardState(),
    now: () => 1_000_000,
    version: "0.1.0",
    allowedOrigins: [],
    calendar: calendarOver(service),
  };
});

async function rpc(method: string, params: Record<string, unknown> = {}) {
  const outcome = await handleMcpPost(
    deps,
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${KEY}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  return (await outcome.response.json()) as {
    result?: {
      structuredContent: Record<string, unknown>;
      isError: boolean;
      content: { text: string }[];
      tools?: { name: string }[];
    };
    error?: { code: number };
  };
}

const call = (name: string, args: Record<string, unknown>) =>
  rpc("tools/call", { name, arguments: args });

const dentist = {
  title: "Dentista",
  starts_at: "2026-12-10T15:00:00+00:00",
  ends_at: "2026-12-10T16:00:00+00:00",
  location: "Lumeira",
  remind_minutes_before: 30,
};

describe("tools/list", () => {
  it("shows the calendar tools only to a mandate that holds their capability", async () => {
    let body = await rpc("tools/list");
    expect(body.result?.tools?.map((t) => t.name)).toEqual([
      "calendar_list",
      "calendar_create",
      "calendar_update",
      "calendar_cancel",
    ]);
    capabilities = ["calendar.read"];
    body = await rpc("tools/list");
    expect(body.result?.tools?.map((t) => t.name)).toEqual(["calendar_list"]);
  });
});

describe("calendar_create", () => {
  it("saves as the mandate's agent, mails a REQUEST and audits an allowed row", async () => {
    const { result } = await call("calendar_create", { ...dentist, project_id: PROJECT_A });
    expect(result?.isError).toBe(false);
    const event = result?.structuredContent.event as CalendarEventRow;
    expect(event).toMatchObject({
      title: "Dentista",
      created_by: "atlas",
      project_id: PROJECT_A,
      invite_status: "sent",
      remind_at: "2026-12-10T14:30:00.000Z",
    });
    expect(result?.structuredContent).toMatchObject({
      invite: { ok: true, method: "REQUEST", message_id: "<m1@example.com>" },
      replayed: false,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(audits).toEqual([
      expect.objectContaining({
        action: "calendar.create",
        outcome: "allowed",
        mandateId: MANDATE,
        projectId: PROJECT_A,
        resource: `calendar_event:${event.id}`,
        metadata: { tool: "calendar_create", invite: "sent" },
      }),
    ]);
  });

  it("refuses without calendar.write before touching anything", async () => {
    capabilities = ["calendar.read"];
    const { result } = await call("calendar_create", dentist);
    expect(result?.structuredContent).toMatchObject({ ok: false, reason: "capability_missing" });
    expect(rows).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
    expect(audits[0]).toMatchObject({ action: "calendar.create", reason: "capability_missing" });
  });

  it("keeps project_id and task_id inside the mandate", async () => {
    let { result } = await call("calendar_create", { ...dentist, project_id: PROJECT_B });
    expect(result?.structuredContent).toMatchObject({ reason: "project_not_in_mandate" });
    ({ result } = await call("calendar_create", { ...dentist, task_id: TASK_B }));
    expect(result?.structuredContent).toMatchObject({ reason: "task_not_in_mandate" });
    ({ result } = await call("calendar_create", {
      ...dentist,
      task_id: "33333333-3333-4333-8333-333333333399",
    }));
    expect(result?.structuredContent).toMatchObject({ reason: "task_not_in_mandate" });
    expect(rows).toHaveLength(0);
    expect(audits.map((a) => [a.outcome, a.reason])).toEqual([
      ["refused", "project_not_in_mandate"],
      ["refused", "task_not_in_mandate"],
      ["refused", "task_not_in_mandate"],
    ]);
    ({ result } = await call("calendar_create", { ...dentist, task_id: TASK_A }));
    expect(result?.isError).toBe(false);
  });

  it("answers the service's time rules as invalid_event with issues", async () => {
    const { result } = await call("calendar_create", {
      ...dentist,
      ends_at: "2026-12-10T14:00:00+00:00",
    });
    expect(result?.isError).toBe(true);
    expect(result?.structuredContent).toMatchObject({
      reason: "invalid_event",
      issues: [{ path: "", message: "O fim tem de ser depois do início" }],
    });
    expect(result?.content[0]?.text).toContain("O fim tem de ser depois do início");
    expect(audits[0]).toMatchObject({ outcome: "refused", reason: "invalid_event" });
  });

  it("schema errors stay the route's invalid_input (unknown keys, bad dates)", async () => {
    const { result } = await call("calendar_create", { ...dentist, colour: "teal" });
    expect(result?.structuredContent).toMatchObject({ reason: "invalid_input" });
    expect(rows).toHaveLength(0);
  });

  it("replays an idempotency_key: one row, one mail, replayed true", async () => {
    const first = await call("calendar_create", {
      ...dentist,
      idempotency_key: "atlas-dentist-01",
    });
    const again = await call("calendar_create", {
      ...dentist,
      idempotency_key: "atlas-dentist-01",
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(idempotentEventId(MANDATE, "atlas-dentist-01"));
    expect(send).toHaveBeenCalledTimes(1);
    expect(again.result?.isError).toBe(false);
    expect(again.result?.structuredContent).toMatchObject({ replayed: true, invite: null });
    expect((again.result?.structuredContent.event as CalendarEventRow).id).toBe(
      (first.result?.structuredContent.event as CalendarEventRow).id,
    );
    expect(audits.at(-1)).toMatchObject({ outcome: "allowed", metadata: { replayed: true } });
  });

  it("refuses the same key for another title (idempotency_conflict)", async () => {
    await call("calendar_create", { ...dentist, idempotency_key: "atlas-dentist-01" });
    const { result } = await call("calendar_create", {
      ...dentist,
      title: "Ginásio",
      idempotency_key: "atlas-dentist-01",
    });
    expect(result?.structuredContent).toMatchObject({ reason: "idempotency_conflict" });
    expect(rows).toHaveLength(1);
  });

  it("an agent slug outside the created_by pattern (agents.slug is free text) still writes and replays", async () => {
    agentSlug = "Atlas.Bot";
    const first = await call("calendar_create", {
      ...dentist,
      idempotency_key: "atlas-dentist-02",
    });
    expect(first.result?.isError).toBe(false);
    const event = first.result?.structuredContent.event as CalendarEventRow;
    expect(event.created_by).toBe("atlas-bot");
    const again = await call("calendar_create", {
      ...dentist,
      idempotency_key: "atlas-dentist-02",
    });
    expect(again.result?.structuredContent).toMatchObject({ replayed: true });
    const edit = await call("calendar_update", { event_id: event.id, title: "Dentista (Lumeira)" });
    expect(edit.result?.isError).toBe(false);
    const cancel = await call("calendar_cancel", { event_id: event.id });
    expect(cancel.result?.isError).toBe(false);
  });

  it("derives a stable RFC 9562 uuid per (mandate, key)", () => {
    const id = idempotentEventId(MANDATE, "atlas-dentist-01");
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(idempotentEventId(MANDATE, "atlas-dentist-01")).toBe(id);
    expect(idempotentEventId(PROJECT_A, "atlas-dentist-01")).not.toBe(id);
  });
});

describe("calendar_update and calendar_cancel", () => {
  beforeEach(() => rows.push(calendarRow({ remind_at: "2026-12-10T09:30:00.000Z" })));

  it("an invite-relevant change mails a new REQUEST with sequence + 1", async () => {
    const { result } = await call("calendar_update", {
      event_id: EVENT_ID,
      starts_at: "2026-12-10T14:00:00+00:00",
      ends_at: "2026-12-10T15:00:00+00:00",
    });
    expect(result?.isError).toBe(false);
    expect(result?.structuredContent.event).toMatchObject({
      sequence: 1,
      remind_at: "2026-12-10T13:30:00.000Z",
    });
    expect(result?.structuredContent.invite).toMatchObject({ ok: true, method: "REQUEST" });
    expect(audits[0]).toMatchObject({
      action: "calendar.update",
      outcome: "allowed",
      resource: `calendar_event:${EVENT_ID}`,
    });
  });

  it("needs something to change, and an existing event", async () => {
    let { result } = await call("calendar_update", { event_id: EVENT_ID });
    expect(result?.structuredContent).toMatchObject({ reason: "invalid_input" });
    ({ result } = await call("calendar_update", {
      event_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
      title: "x",
    }));
    expect(result?.structuredContent).toMatchObject({ reason: "event_not_found" });
  });

  it("cancels without approval (METHOD:CANCEL); a second cancel mails nothing", async () => {
    const { result } = await call("calendar_cancel", { event_id: EVENT_ID });
    expect(result?.isError).toBe(false);
    expect(result?.structuredContent.event).toMatchObject({ status: "cancelled", sequence: 1 });
    expect(result?.structuredContent.invite).toMatchObject({ ok: true, method: "CANCEL" });
    const again = await call("calendar_cancel", { event_id: EVENT_ID });
    expect(again.result?.structuredContent.invite).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    const edit = await call("calendar_update", { event_id: EVENT_ID, title: "x" });
    expect(edit.result?.structuredContent).toMatchObject({ reason: "event_cancelled" });
  });
});

describe("mandate boundary on the stored event (security review)", () => {
  const FOREIGN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaab1";
  const FOREIGN_TASK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaab2";
  beforeEach(() =>
    rows.push(
      calendarRow({ id: FOREIGN, project_id: PROJECT_B }),
      calendarRow({ id: FOREIGN_TASK, task_id: TASK_B }),
      calendarRow({ id: EVENT_ID }),
    ),
  );

  it("refuses to update an event linked to a project outside the mandate, and audits it", async () => {
    const { result } = await call("calendar_update", { event_id: FOREIGN, title: "x" });
    expect(result?.structuredContent).toMatchObject({
      ok: false,
      reason: "project_not_in_mandate",
    });
    expect(rows.find((r) => r.id === FOREIGN)).toMatchObject({ title: "Dentista", sequence: 0 });
    expect(send).not.toHaveBeenCalled();
    expect(audits).toEqual([
      expect.objectContaining({
        action: "calendar.update",
        outcome: "refused",
        reason: "project_not_in_mandate",
        resource: `calendar_event:${FOREIGN}`,
      }),
    ]);
  });

  it("refuses to cancel a foreign project's event, or one linked to a foreign task", async () => {
    let { result } = await call("calendar_cancel", { event_id: FOREIGN });
    expect(result?.structuredContent).toMatchObject({ reason: "project_not_in_mandate" });
    ({ result } = await call("calendar_cancel", { event_id: FOREIGN_TASK }));
    expect(result?.structuredContent).toMatchObject({ reason: "task_not_in_mandate" });
    expect(rows.every((r) => r.status === "scheduled")).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(audits.map((a) => [a.action, a.outcome, a.reason])).toEqual([
      ["calendar.cancel", "refused", "project_not_in_mandate"],
      ["calendar.cancel", "refused", "task_not_in_mandate"],
    ]);
  });

  it("an unlinked event can be cancelled by any calendar.write mandate", async () => {
    const { result } = await call("calendar_cancel", { event_id: EVENT_ID });
    expect(result?.isError).toBe(false);
    expect(result?.structuredContent.event).toMatchObject({ status: "cancelled" });
  });

  it("refuses a patch that moves an event into a foreign project or task", async () => {
    let { result } = await call("calendar_update", { event_id: EVENT_ID, project_id: PROJECT_B });
    expect(result?.structuredContent).toMatchObject({ reason: "project_not_in_mandate" });
    ({ result } = await call("calendar_update", { event_id: EVENT_ID, task_id: TASK_B }));
    expect(result?.structuredContent).toMatchObject({ reason: "task_not_in_mandate" });
    expect(rows.find((r) => r.id === EVENT_ID)).toMatchObject({ project_id: null, task_id: null });
    ({ result } = await call("calendar_update", { event_id: EVENT_ID, project_id: PROJECT_A }));
    expect(result?.isError).toBe(false);
  });
});

describe("calendar_list", () => {
  it("lists the agenda with calendar.read alone", async () => {
    capabilities = ["calendar.read"];
    rows.push(calendarRow());
    const { result } = await call("calendar_list", {});
    expect(result?.isError).toBe(false);
    expect(result?.structuredContent).toMatchObject({ count: 1 });
    expect(audits[0]).toMatchObject({ action: "calendar.list", outcome: "allowed" });
  });
});

describe("failing closed", () => {
  it("an audit row that cannot be written fails the call", async () => {
    failAudit = true;
    const body = await call("calendar_list", {});
    expect(body.error?.code).toBe(RPC_ERROR.internalError);
  });

  it("without the calendar wired, the tools are an internal error, never a silent success", async () => {
    delete deps.calendar;
    const body = await call("calendar_list", {});
    expect(body.error?.code).toBe(RPC_ERROR.internalError);
  });
});
