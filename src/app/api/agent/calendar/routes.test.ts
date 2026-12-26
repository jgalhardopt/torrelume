/**
 * @vitest-environment node
 *
 * The Agent API calendar routes (docs/02 §4 addendum "Calendar", ADR-0023 D7/D8): real
 * route files and handlers, the real calendar service over an in-memory `calendar_events`, a fake
 * mailer. No SMTP connection and no database are ever opened.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentDeps } from "@/lib/agent-api/http";
import { createMemoryAgentRepository } from "@/lib/agent-api/memory-repository";
import type { CalendarEventRow, InviteSendResult } from "@/lib/calendar/mail";
import type { ApiScope } from "@/lib/contracts";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";
import { calendarRow, fakeCalendarDb } from "@/test/calendar-fake-db";

const state = vi.hoisted(() => ({ deps: null as AgentDeps | null }));

vi.mock("@/lib/agent-api/deps", () => ({
  createAgentDeps: (): AgentDeps => {
    if (!state.deps) throw new Error("test deps not set");
    return state.deps;
  },
}));

const listRoute = await import("./events/route");
const itemRoute = await import("./events/[id]/route");

const KEY = generateApiKey();
const KEY_HASH = hashApiKey(KEY);
const NOW = new Date("2026-12-07T12:00:00.000Z");
const EVENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

let rows: CalendarEventRow[];
let scopes: ApiScope[];
let keyName: string;
let logs: string[];
let send: ReturnType<
  typeof vi.fn<(e: CalendarEventRow, m: "REQUEST" | "CANCEL") => Promise<InviteSendResult>>
>;

const ctx = (id = EVENT_ID) => ({ params: Promise.resolve({ id }) });
const url = (path: string) => `http://localhost/api/agent/calendar${path}`;

function req(
  method: string,
  path: string,
  body?: unknown,
  auth: string | null = `Bearer ${KEY}`,
): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (auth !== null) headers.set("authorization", auth);
  return new Request(url(path), {
    method,
    headers,
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

const lastLog = () => JSON.parse(logs.at(-1) ?? "{}") as Record<string, unknown>;

const dentist = {
  title: "Dentista",
  location: "Faro",
  starts_at: "2026-12-10T10:00:00+00:00",
  ends_at: "2026-12-10T11:00:00+00:00",
  remind_minutes_before: 30,
};

beforeEach(() => {
  rows = [];
  scopes = ["agent:read", "agent:act"];
  keyName = "atlas";
  send = vi.fn(async (_e, method) => ({
    ok: true as const,
    method,
    messageId: "<m1@example.com>",
  }));
  state.deps = {
    repo: createMemoryAgentRepository({ agents: [], projects: [], tasks: [] }),
    now: () => NOW,
    lookupApiKey: (hash) =>
      hash === KEY_HASH
        ? {
            id: "44444444-4444-4444-8444-444444444444",
            name: keyName,
            scopes,
            revoked_at: null,
            suspended_at: null,
            agent_id: null,
          }
        : null,
    calendar: { db: fakeCalendarDb(rows).db, send, now: () => NOW },
  };
  logs = [];
  vi.spyOn(console, "info").mockImplementation((line: unknown) => void logs.push(String(line)));
  vi.spyOn(console, "warn").mockImplementation((line: unknown) => void logs.push(String(line)));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the author of an agent's write", () => {
  it("is the key's name as a slug, so a free-text key name (Settings) can still write", async () => {
    // api_keys.name is free text (up to 100 characters, any case); created_by is a slug.
    keyName = "Atlas (Telegram) — Alex";
    const created = await listRoute.POST(req("POST", "/events", dentist));
    expect(created.status).toBe(201);
    const { event } = (await created.json()) as { event: CalendarEventRow };
    expect(event.created_by).toBe("atlas-telegram-alex");
    const patched = await itemRoute.PATCH(
      req("PATCH", `/events/${event.id}`, { title: "Dentista (Faro)" }),
      ctx(event.id),
    );
    expect(patched.status).toBe(200);
    const cancelled = await itemRoute.DELETE(req("DELETE", `/events/${event.id}`), ctx(event.id));
    expect(cancelled.status).toBe(200);
  });

  it("keeps a name that already is a slug as it is", async () => {
    keyName = "hermes:dev";
    const created = await listRoute.POST(req("POST", "/events", dentist));
    expect(((await created.json()) as { event: CalendarEventRow }).event.created_by).toBe(
      "hermes:dev",
    );
  });
});

describe("auth and scope", () => {
  it("401s without a key, on every method", async () => {
    for (const res of [
      await listRoute.GET(req("GET", "/events", undefined, null)),
      await listRoute.POST(req("POST", "/events", dentist, null)),
      await itemRoute.PATCH(req("PATCH", `/events/${EVENT_ID}`, { title: "x" }, null), ctx()),
      await itemRoute.DELETE(req("DELETE", `/events/${EVENT_ID}`, undefined, null), ctx()),
    ]) {
      expect(res.status).toBe(401);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("unauthorized");
    }
    expect(send).not.toHaveBeenCalled();
    expect(rows).toHaveLength(0);
  });

  it("403s a key without agent:read on GET", async () => {
    scopes = ["ingest"];
    const res = await listRoute.GET(req("GET", "/events"));
    expect(res.status).toBe(403);
  });

  it("403s a read-only key on POST, PATCH and DELETE (a mandate key has no scopes at all)", async () => {
    rows.push(calendarRow());
    scopes = ["agent:read"];
    expect((await listRoute.POST(req("POST", "/events", dentist))).status).toBe(403);
    expect(
      (await itemRoute.PATCH(req("PATCH", `/events/${EVENT_ID}`, { title: "x" }), ctx())).status,
    ).toBe(403);
    scopes = [];
    expect((await itemRoute.DELETE(req("DELETE", `/events/${EVENT_ID}`), ctx())).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
    expect(rows[0]!.status).toBe("scheduled");
  });
});

describe("POST /api/agent/calendar/events", () => {
  it("creates as the key's agent, mails a REQUEST and answers snake_case", async () => {
    const res = await listRoute.POST(req("POST", "/events", dentist));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { event: CalendarEventRow; invite: Record<string, unknown> };
    expect(body.event).toMatchObject({
      title: "Dentista",
      created_by: "atlas",
      sequence: 0,
      status: "scheduled",
      invite_status: "sent",
      starts_at: "2026-12-10T10:00:00.000Z",
      remind_at: "2026-12-10T09:30:00.000Z",
      reminded_at: null,
    });
    expect(body.invite).toEqual({ ok: true, method: "REQUEST", message_id: "<m1@example.com>" });
    expect(body.invite).not.toHaveProperty("messageId");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![1]).toBe("REQUEST");
    expect(lastLog()).toMatchObject({
      route: "agent.calendar.create",
      status: 201,
      source: "atlas",
    });
  });

  it("still 201s when the mail fails: the event is saved with invite_status failed", async () => {
    send.mockResolvedValueOnce({ ok: false, method: "REQUEST", error: "SMTP 535" });
    const res = await listRoute.POST(req("POST", "/events", dentist));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { event: CalendarEventRow; invite: unknown };
    expect(body.event.invite_status).toBe("failed");
    expect(body.invite).toEqual({ ok: false, method: "REQUEST", error: "SMTP 535" });
  });

  it("400s an invalid body with validation_error and zod details, and saves nothing", async () => {
    const res = await listRoute.POST(req("POST", "/events", { title: "", starts_at: "amanhã" }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; details?: unknown } };
    expect(body.error.code).toBe("validation_error");
    expect(body.error.details).toBeDefined();
    expect(rows).toHaveLength(0);
    expect(lastLog()).toMatchObject({ status: 400, error: "validation_error" });
  });

  it("400s a time rule the schema cannot see (end before start)", async () => {
    const res = await listRoute.POST(
      req("POST", "/events", { ...dentist, ends_at: "2026-12-10T09:00:00+00:00" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: { code: "validation_error", message: "O fim tem de ser depois do início" },
    });
  });

  it("400s unknown fields (strict) and bad JSON", async () => {
    expect(
      (await listRoute.POST(req("POST", "/events", { ...dentist, color: "red" }))).status,
    ).toBe(400);
    const bad = await listRoute.POST(req("POST", "/events", "{not json"));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe("invalid_request");
  });
});

describe("GET /api/agent/calendar/events", () => {
  beforeEach(() => {
    rows.push(
      calendarRow({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        title: "B",
        starts_at: "2026-12-12T10:00:00.000Z",
        ends_at: "2026-12-12T11:00:00.000Z",
      }),
      calendarRow({ title: "A" }),
      calendarRow({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3", title: "C", status: "cancelled" }),
      calendarRow({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4",
        title: "Far",
        starts_at: "2027-02-01T10:00:00.000Z",
        ends_at: "2027-02-01T11:00:00.000Z",
      }),
    );
  });

  it("lists the next 14 days by start, without cancelled events by default", async () => {
    const res = await listRoute.GET(req("GET", "/events"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { events: CalendarEventRow[] };
    expect(body.events.map((e) => e.title)).toEqual(["A", "B"]);
  });

  it("takes from/to (an unencoded + offset included) and include_cancelled=1", async () => {
    const res = await listRoute.GET(
      req("GET", "/events?from=2026-12-10T00:00:00+00:00&to=2026-12-11&include_cancelled=1"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { events: CalendarEventRow[] };
    expect(body.events.map((e) => e.title).sort()).toEqual(["A", "C"]);
  });

  it("400s an unknown parameter, a bad flag and a range over 92 days", async () => {
    expect((await listRoute.GET(req("GET", "/events?start=2026-12-10"))).status).toBe(400);
    expect((await listRoute.GET(req("GET", "/events?include_cancelled=yes"))).status).toBe(400);
    const wide = await listRoute.GET(req("GET", "/events?from=2026-01-01&to=2026-12-31"));
    expect(wide.status).toBe(400);
    expect(((await wide.json()) as { error: { code: string } }).error.code).toBe(
      "validation_error",
    );
  });
});

describe("PATCH /api/agent/calendar/events/:id", () => {
  beforeEach(() => rows.push(calendarRow({ remind_at: "2026-12-10T09:30:00.000Z" })));

  it("an invite-relevant change bumps the sequence and mails a new REQUEST", async () => {
    const res = await itemRoute.PATCH(
      req("PATCH", `/events/${EVENT_ID}`, {
        starts_at: "2026-12-10T15:00:00+00:00",
        ends_at: "2026-12-10T16:00:00+00:00",
      }),
      ctx(),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { event: CalendarEventRow; invite: Record<string, unknown> };
    expect(body.event).toMatchObject({ sequence: 1, remind_at: "2026-12-10T14:30:00.000Z" });
    expect(body.invite).toMatchObject({
      ok: true,
      method: "REQUEST",
      message_id: expect.any(String),
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("a reminder-only change mails nothing (invite: null)", async () => {
    const res = await itemRoute.PATCH(
      req("PATCH", `/events/${EVENT_ID}`, { remind_minutes_before: 10 }),
      ctx(),
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { invite: unknown }).invite).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("400s an empty patch, 404s an unknown or malformed id, 409s a cancelled event", async () => {
    expect((await itemRoute.PATCH(req("PATCH", `/events/${EVENT_ID}`, {}), ctx())).status).toBe(
      400,
    );
    const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
    expect(
      (await itemRoute.PATCH(req("PATCH", `/events/${other}`, { title: "x" }), ctx(other))).status,
    ).toBe(404);
    expect(
      (await itemRoute.PATCH(req("PATCH", "/events/nope", { title: "x" }), ctx("nope"))).status,
    ).toBe(404);
    rows[0]!.status = "cancelled";
    const res = await itemRoute.PATCH(req("PATCH", `/events/${EVENT_ID}`, { title: "x" }), ctx());
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("cancelled");
  });
});

describe("DELETE /api/agent/calendar/events/:id", () => {
  beforeEach(() => rows.push(calendarRow()));

  it("cancels without approval: status cancelled, sequence + 1, METHOD:CANCEL", async () => {
    const res = await itemRoute.DELETE(req("DELETE", `/events/${EVENT_ID}`), ctx());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { event: CalendarEventRow; invite: Record<string, unknown> };
    expect(body.event).toMatchObject({ status: "cancelled", sequence: 1, invite_status: "sent" });
    expect(body.invite).toEqual({ ok: true, method: "CANCEL", message_id: "<m1@example.com>" });
    expect(rows).toHaveLength(1); // never a row delete
    expect(lastLog()).toMatchObject({
      route: "agent.calendar.cancel",
      status: 200,
      source: "atlas",
    });
  });

  it("a second cancel is 200 with invite null and no mail", async () => {
    await itemRoute.DELETE(req("DELETE", `/events/${EVENT_ID}`), ctx());
    const again = await itemRoute.DELETE(req("DELETE", `/events/${EVENT_ID}`), ctx());
    expect(again.status).toBe(200);
    expect(((await again.json()) as { invite: unknown }).invite).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("404s an unknown event", async () => {
    const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
    expect((await itemRoute.DELETE(req("DELETE", `/events/${other}`), ctx(other))).status).toBe(
      404,
    );
  });
});
