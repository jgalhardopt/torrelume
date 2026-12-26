/**
 * @vitest-environment node
 *
 * `GET /api/agent/briefing` → `agenda_today` (docs/02 §4 addendum, ADR-0023
 * amendment): present, empty and degraded, over the real calendar service and an in-memory
 * `calendar_events`. The calendar is never allowed to fail the briefing.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CalendarEventRow } from "@/lib/calendar/mail";
import { type ApiScope } from "@/lib/contracts";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";
import type { Database } from "@/lib/db/types";
import { calendarRow, fakeCalendarDb } from "@/test/calendar-fake-db";

import { agentBriefingSchema } from "./briefing";
import type { AgentDeps } from "./http";
import { createMemoryAgentRepository, type MemoryAgentRepository } from "./memory-repository";
import { briefing, handleBriefing } from "./service";

const KEY = generateApiKey();
const KEY_HASH = hashApiKey(KEY);
/** 08:30 in Lisbon (WET, UTC+0) on 8 December 2026 — the morning cron. */
const NOW = new Date("2026-12-08T08:30:00.000Z");

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OPEN_TASK = "33333333-3333-4333-8333-333333333331";
const DONE_TASK = "33333333-3333-4333-8333-333333333332";
const URGENT_TASK = "33333333-3333-4333-8333-333333333333";
const MISSING_TASK = "33333333-3333-4333-8333-333333333339";

const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa${String(n).padStart(2, "0")}`;

let repo: MemoryAgentRepository;
let rows: CalendarEventRow[];
let calendarDb: SupabaseClient<Database> | null;
let scopes: ApiScope[];

function seed(): MemoryAgentRepository {
  return createMemoryAgentRepository({
    agents: [],
    projects: [{ id: PROJECT, slug: "torrelume", name: "torrelume" }],
    tasks: [
      { id: OPEN_TASK, title: "Marcar o dentista", project_id: PROJECT },
      { id: DONE_TASK, title: "Preparar a reunião", project_id: PROJECT, status: "done" },
      { id: URGENT_TASK, title: "Repor o webhook", project_id: PROJECT, priority: "urgent" },
    ],
  });
}

function deps(): AgentDeps {
  return {
    repo,
    now: () => NOW,
    lookupApiKey: (hash) =>
      hash === KEY_HASH
        ? {
            id: "44444444-4444-4444-8444-444444444444",
            name: "atlas",
            scopes,
            revoked_at: null,
            suspended_at: null,
            agent_id: null,
          }
        : null,
    ...(calendarDb === null ? {} : { calendar: { db: calendarDb, now: () => NOW } }),
  };
}

/** A `calendar_events` that answers every query with a Postgres error. */
function erroringDb(): SupabaseClient<Database> {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "lt", "gte", "order", "limit"]) {
    builder[method] = () => builder;
  }
  builder.then = (ok: (v: unknown) => unknown) =>
    Promise.resolve({
      data: null,
      error: { message: 'relation "calendar_events" does not exist' },
    }).then(ok);
  return { from: () => builder } as unknown as SupabaseClient<Database>;
}

/** A client that throws as soon as it is used. */
function throwingDb(): SupabaseClient<Database> {
  return {
    from: () => {
      throw new Error("fetch failed");
    },
  } as unknown as SupabaseClient<Database>;
}

beforeEach(() => {
  repo = seed();
  rows = [
    calendarRow({
      id: id(1),
      title: "Reunião",
      starts_at: "2026-12-08T14:00:00.000Z",
      ends_at: "2026-12-08T15:00:00.000Z",
      task_id: DONE_TASK,
    }),
    calendarRow({
      id: id(2),
      title: "Dentista",
      location: "Lumeira",
      starts_at: "2026-12-08T09:30:00.000Z",
      ends_at: "2026-12-08T10:00:00.000Z",
      task_id: OPEN_TASK,
    }),
    calendarRow({
      id: id(3),
      title: "Feriado",
      all_day: true,
      starts_at: "2026-12-08T00:00:00.000Z",
      ends_at: "2026-12-08T00:00:00.000Z",
    }),
    calendarRow({ id: id(4), title: "Cancelado", status: "cancelled" }),
    calendarRow({
      id: id(5),
      title: "Ontem à noite",
      starts_at: "2026-12-07T23:00:00.000Z",
      ends_at: "2026-12-08T00:00:00.000Z",
    }),
    calendarRow({
      id: id(6),
      title: "Amanhã",
      starts_at: "2026-12-09T09:00:00.000Z",
      ends_at: "2026-12-09T10:00:00.000Z",
    }),
    calendarRow({
      id: id(7),
      title: "Tarefa apagada",
      starts_at: "2026-12-08T18:00:00.000Z",
      ends_at: "2026-12-08T19:00:00.000Z",
      task_id: MISSING_TASK,
    }),
  ];
  calendarDb = fakeCalendarDb(rows).db;
  scopes = ["agent:read"];
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("agenda_today", () => {
  it("lists today's events in Lisbon, all-day first, with the linked task's title", async () => {
    const result = await briefing(deps());
    expect(() => agentBriefingSchema.parse(result)).not.toThrow();
    const agenda = result.agenda_today;
    expect(agenda).not.toBeNull();
    expect(agenda?.date).toBe("2026-12-08");
    expect(agenda?.total).toBe(4);
    expect(agenda?.events.map((e) => [e.title, e.time_pt, e.task_title])).toEqual([
      ["Feriado", "Dia inteiro", null],
      ["Dentista", "09:30–10:00", "Marcar o dentista"], // an open task the briefing loaded
      ["Reunião", "14:00–15:00", "Preparar a reunião"], // a done task, looked up by id
      ["Tarefa apagada", "18:00–19:00", null], // the task is gone: the id stays, no title
    ]);
    expect(agenda?.events[1]).toMatchObject({
      id: id(2),
      location: "Lumeira",
      all_day: false,
      task_id: OPEN_TASK,
      starts_at: "2026-12-08T09:30:00.000Z",
      ends_at: "2026-12-08T10:00:00.000Z",
    });
    expect(agenda?.events[3]?.task_id).toBe(MISSING_TASK);
  });

  it("is an empty list on a day with no events", async () => {
    calendarDb = fakeCalendarDb([]).db;
    const result = await briefing(deps());
    expect(result.agenda_today).toEqual({
      date: "2026-12-08",
      timezone: "Europe/Lisbon",
      events: [],
      total: 0,
    });
  });

  it("leaves every other field as it was", async () => {
    const withAgenda = await briefing(deps());
    repo = seed();
    calendarDb = null;
    const without = await briefing(deps());
    const { agenda_today: a, ...restA } = withAgenda;
    const { agenda_today: b, ...restB } = without;
    expect(a).not.toBeNull();
    expect(b).toBeNull();
    expect(restA).toEqual(restB);
    expect(restA.text_pt).not.toContain("Dentista");
  });

  it.each([
    ["the calendar table answers an error", erroringDb],
    ["the client throws", throwingDb],
  ])("is null, and the briefing still answers, when %s", async (_label, makeDb) => {
    calendarDb = makeDb();
    const outcome = await handleBriefing(
      deps(),
      new Request("http://localhost/api/agent/briefing", {
        headers: { authorization: `Bearer ${KEY}` },
      }),
    );
    expect(outcome.status).toBe(200);
    const body = agentBriefingSchema.parse(outcome.body);
    expect(body.agenda_today).toBeNull();
    expect(body.urgent_tasks.map((task) => task.id)).toEqual([URGENT_TASK]);
    expect(body.text_pt).toContain("1 tarefa urgente");
  });

  it("is null when no calendar is bound", async () => {
    calendarDb = null;
    expect((await briefing(deps())).agenda_today).toBeNull();
  });

  it("keeps the agenda when the task-title lookup fails", async () => {
    vi.spyOn(repo, "findTasksByIds").mockRejectedValue(new Error("tasks down"));
    const agenda = (await briefing(deps())).agenda_today;
    expect(agenda?.total).toBe(4);
    expect(agenda?.events.map((e) => e.task_title)).toEqual([
      null,
      "Marcar o dentista",
      null,
      null,
    ]);
  });

  it("reads nothing for a key without agent:read (the calendar GET's own rule)", async () => {
    scopes = ["agent:act", "ingest"];
    const fake = fakeCalendarDb(rows);
    calendarDb = fake.db;
    const outcome = await handleBriefing(
      deps(),
      new Request("http://localhost/api/agent/briefing", {
        headers: { authorization: `Bearer ${KEY}` },
      }),
    );
    expect(outcome.status).toBe(403);
    expect(fake.calls).toEqual([]);
  });
});
