import { describe, expect, it } from "vitest";

import {
  agentNameFor,
  activityLabel,
  dayHeading,
  previousDayKey,
  buildFeed,
  groupByDay,
  buildCursor,
  cursorFilter,
  parseCursor,
  type FeedEvent,
} from "./feed";

const TASK = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";

const event = (over: Partial<FeedEvent> = {}): FeedEvent => ({
  id: 1,
  task_id: TASK,
  type: "created",
  actor: "admin",
  payload: {},
  created_at: "2026-09-18T10:00:00.000Z",
  ...over,
});

describe("activityLabel", () => {
  it("maps known event types to pt-PT verbs and falls back to the raw type", () => {
    expect(activityLabel("approval.decided")).toBe("decidiu uma aprovação");
    expect(activityLabel("weird.new.type")).toBe("weird.new.type");
  });
});

describe("buildFeed", () => {
  it("joins events with their task and project names", () => {
    const events = [event({ id: 2, type: "comment", payload: { note_md: "meio caminho" } })];
    const tasks = [{ id: TASK, title: "Publicar o site", project_id: PROJECT }];
    const projects = [{ id: PROJECT, name: "Obra" }];

    expect(buildFeed(events, tasks, projects)).toEqual([
      {
        id: 2,
        type: "comment",
        actor: "admin",
        created_at: "2026-09-18T10:00:00.000Z",
        task_id: TASK,
        task_title: "Publicar o site",
        project_id: PROJECT,
        project_name: "Obra",
        detail: "meio caminho",
        actor_name: null,
      },
    ]);
  });

  it("tolerates a deleted/unknown task and an inbox task", () => {
    const events = [event({ id: 3, task_id: "99999999-9999-4999-8999-999999999999" })];
    const [item] = buildFeed(events, [], []);
    expect(item).toMatchObject({ task_title: null, project_id: null, project_name: null });
  });

  it("extracts status/decision/fields details when there is no note", () => {
    expect(buildFeed([event({ payload: { status: "done" } })], [], [])[0]?.detail).toBe(
      "Concluída",
    );
    expect(
      buildFeed([event({ payload: { fields: ["priority", "deadline_at"] } })], [], [])[0]?.detail,
    ).toBe("prioridade, prazo");
  });
});

/**
 * The trigger's `system` row and the UI's `admin` row describe one gesture.
 * The feed keeps the row that names the actor; the raw rows stay in `task_events`.
 */
describe("buildFeed — trigger twin collapse", () => {
  const systemRow = (over: Partial<FeedEvent> = {}) =>
    event({ type: "status", actor: "system", payload: { from: "todo", to: "done" }, ...over });
  const adminRow = (over: Partial<FeedEvent> = {}) =>
    event({ type: "status", actor: "admin", payload: { via: "ui", status: "done" }, ...over });

  it("collapses the same-second system/admin pair into the admin row", () => {
    const items = buildFeed([systemRow({ id: 2 }), adminRow({ id: 1 })], [], []);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 1, actor: "admin", type: "status" });
  });

  it("prefers the admin row whichever order the pair arrives in", () => {
    const items = buildFeed([adminRow({ id: 3 }), systemRow({ id: 2 })], [], []);

    expect(items).toHaveLength(1);
    expect(items[0]?.actor).toBe("admin");
    expect(items[0]?.id).toBe(3);
  });

  it("collapses the observed triple (two admin rows + the system row) to one", () => {
    const items = buildFeed(
      [adminRow({ id: 151 }), adminRow({ id: 150 }), systemRow({ id: 149 })],
      [],
      [],
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 151, actor: "admin" });
  });

  it("keeps two different statuses inside the window (a real burst)", () => {
    const items = buildFeed(
      [
        adminRow({ id: 3, payload: { via: "ui", status: "done" } }),
        systemRow({ id: 2, payload: { from: "todo", to: "in_progress" } }),
      ],
      [],
      [],
    );

    expect(items).toHaveLength(2);
  });

  it("never merges rows whose payload carries no readable status", () => {
    const items = buildFeed(
      [systemRow({ id: 2, payload: {} }), adminRow({ id: 1, payload: {} })],
      [],
      [],
    );

    expect(items).toHaveLength(2);
  });

  it("keeps two rows by the same actor (two comments are both real)", () => {
    const items = buildFeed(
      [adminRow({ id: 2, type: "comment" }), adminRow({ id: 1, type: "comment" })],
      [],
      [],
    );

    expect(items).toHaveLength(2);
  });

  it("keeps a genuine second change outside the window", () => {
    const items = buildFeed(
      [
        systemRow({ id: 2, created_at: "2026-09-18T10:00:30.000Z" }),
        adminRow({ id: 1, created_at: "2026-09-18T10:00:00.000Z" }),
      ],
      [],
      [],
    );

    expect(items).toHaveLength(2);
  });

  it("keeps same-second events of different types", () => {
    const items = buildFeed(
      [systemRow({ id: 2, type: "update" }), adminRow({ id: 1, type: "status" })],
      [],
      [],
    );

    expect(items).toHaveLength(2);
  });

  it("collapses across a page boundary only inside the same page", () => {
    const items = buildFeed([systemRow({ id: 9 })], [], []);

    // The twin was on the older page; this page still shows the system row.
    expect(items).toHaveLength(1);
    expect(items[0]?.actor).toBe("system");
  });
});

describe("feed cursors", () => {
  const cursor = { created_at: "2026-09-18T10:00:00.000Z", id: 42 };

  it("round-trips through the URL string", () => {
    expect(parseCursor(buildCursor(cursor))).toEqual(cursor);
    expect(parseCursor(undefined)).toBeNull();
  });

  it("rejects malformed values instead of trusting a crafted URL", () => {
    expect(parseCursor("not-a-cursor")).toBeNull();
    expect(parseCursor("2026-09-18T10:00:00.000Z")).toBeNull();
    expect(parseCursor("2026-09-18T10:00:00.000Z_abc")).toBeNull();
    expect(parseCursor("_42")).toBeNull();
    expect(parseCursor("garbage_12")).toBeNull();
    expect(parseCursor("2026-13-99T99:99:99.000Z_12")).toBeNull();
  });

  it("filters strictly older, tie-broken on id", () => {
    expect(cursorFilter(cursor)).toBe(
      "created_at.lt.2026-09-18T10:00:00.000Z,and(created_at.eq.2026-09-18T10:00:00.000Z,id.lt.42)",
    );
  });
});

describe("groupByDay", () => {
  it("groups consecutive events by Lisbon calendar day", () => {
    const base = {
      actor: "admin",
      task_id: TASK,
      task_title: null,
      project_id: null,
      project_name: null,
      detail: null,
      actor_name: null,
      type: "created",
    };
    const items = [
      { ...base, id: 3, created_at: "2026-11-13T23:30:00.000Z" },
      { ...base, id: 2, created_at: "2026-11-13T10:00:00.000Z" },
      { ...base, id: 1, created_at: "2026-11-12T10:00:00.000Z" },
    ];
    const days = groupByDay(items);
    expect(days.map((d) => [d.key, d.items.length])).toEqual([
      ["2026-11-13", 2],
      ["2026-11-12", 1],
    ]);
  });
});

describe("dayHeading (one rule for the page and the Sala)", () => {
  /** Saturday 14 Nov 2026, 10:00 in Lisbon. */
  const NOW = new Date("2026-11-14T10:00:00.000Z");

  it("says Hoje, Ontem, then the date", () => {
    expect(dayHeading("2026-11-14", NOW)).toBe("Hoje");
    expect(dayHeading("2026-11-13", NOW)).toBe("Ontem");
    expect(dayHeading("2026-11-02", NOW)).toBe("2 nov 2026");
  });

  it("takes Ontem as the calendar day before, across the March clock change", () => {
    // Monday 30 Mar 2026, 00:30 in Lisbon (WEST) = 23:30 UTC on Sunday. The Sunday was 23 hours
    // long, so "now − 24 h" lands on Saturday 28 and used to call the Sunday "29 mar 2026".
    const monday = new Date("2026-03-29T23:30:00.000Z");
    expect(dayHeading("2026-03-30", monday)).toBe("Hoje");
    expect(dayHeading("2026-03-29", monday)).toBe("Ontem");
    expect(dayHeading("2026-03-28", monday)).toBe("28 mar 2026");
  });

  it("steps back over month and year ends", () => {
    expect(previousDayKey("2026-03-01")).toBe("2026-02-28");
    expect(previousDayKey("2028-03-01")).toBe("2028-02-29");
    expect(previousDayKey("2027-01-01")).toBe("2026-12-31");
  });
});

// One worker, one name.
describe("agentNameFor", () => {
  const agents = [
    { slug: "ops", name: "Hermes Ops", hermes_profile: "ops" },
    { slug: "reviewer-sonnet", name: "Revisor Sonnet", hermes_profile: null },
  ];

  it("names an agent or a Hermes worker the agents table knows", () => {
    expect(agentNameFor("agent:ops", agents)).toBe("Hermes Ops");
    expect(agentNameFor("hermes:ops", agents)).toBe("Hermes Ops");
    expect(agentNameFor("agent:reviewer-sonnet", agents)).toBe("Revisor Sonnet");
  });

  it("leaves everyone else to actorLabel", () => {
    expect(agentNameFor("agent:unknown", agents)).toBeNull();
    expect(agentNameFor("admin", agents)).toBeNull();
    expect(agentNameFor("atlas", agents)).toBeNull();
  });
});
