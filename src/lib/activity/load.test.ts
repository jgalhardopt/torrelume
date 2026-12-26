import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/db/types";
import type { SupabaseClient } from "@supabase/supabase-js";

import { loadFeed } from "./load";

type Rows = Readonly<Record<string, readonly unknown[]>>;

const TASK = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";

/** A thenable PostgREST builder per table; a table in `failing` answers with an error. */
function client(rows: Rows, failing: readonly string[] = []) {
  const calls: { table: string; method: string; args: unknown[] }[] = [];
  const from = vi.fn((table: string) => {
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "order", "limit", "in", "or"]) {
      builder[method] = (...args: unknown[]) => {
        calls.push({ table, method, args });
        return builder;
      };
    }
    builder.then = (resolve: (value: unknown) => unknown) =>
      Promise.resolve(
        failing.includes(table)
          ? { data: null, error: { message: `${table} is down` } }
          : { data: rows[table] ?? [], error: null },
      ).then(resolve);
    return builder;
  });
  return { supabase: { from } as unknown as SupabaseClient<Database>, calls };
}

const ROWS: Rows = {
  task_events: [
    {
      id: 7,
      task_id: TASK,
      type: "created",
      actor: "agent:owner",
      payload: {},
      created_at: "2026-11-14T09:00:00.000Z",
    },
  ],
  tasks: [{ id: TASK, title: "Publicar", project_id: PROJECT }],
  projects: [{ id: PROJECT, name: "Obra" }],
  agents: [{ slug: "owner", name: "Agente do Alex", hermes_profile: null }],
};

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadFeed (one read for /activity and the Sala)", () => {
  it("joins the task and project names, with bounded, named selects", async () => {
    const { supabase, calls } = client(ROWS);
    const feed = await loadFeed(supabase, { limit: 2 });

    expect(feed).toEqual({
      ok: true,
      full: false,
      items: [
        expect.objectContaining({
          task_title: "Publicar",
          project_name: "Obra",
          // An agent actor carries its agents-table name.
          actor_name: "Agente do Alex",
        }),
      ],
    });
    const selects = calls.filter((call) => call.method === "select").map((call) => call.args[0]);
    expect(selects).not.toContain("*");
    expect(calls.filter((call) => call.method === "limit").map((call) => call.table)).toEqual([
      "task_events",
      "tasks",
      "projects",
      "agents",
    ]);
  });

  it("is an error, not a feed without names, when a name read fails", async () => {
    expect(await loadFeed(client(ROWS, ["tasks"]).supabase, { limit: 60 })).toEqual({ ok: false });
    expect(await loadFeed(client(ROWS, ["projects"]).supabase, { limit: 60 })).toEqual({
      ok: false,
    });
    expect(await loadFeed(client(ROWS, ["agents"]).supabase, { limit: 60 })).toEqual({
      ok: false,
    });
    expect(await loadFeed(client(ROWS, ["task_events"]).supabase, { limit: 60 })).toEqual({
      ok: false,
    });
  });

  it("says the page is full when the events read filled it", async () => {
    const feed = await loadFeed(client(ROWS).supabase, { limit: 1 });
    expect(feed.ok && feed.full).toBe(true);
  });

  it("reads strictly older events behind a cursor", async () => {
    const { supabase, calls } = client(ROWS);
    await loadFeed(supabase, { limit: 60, before: { created_at: "2026-11-14T09:00:00Z", id: 7 } });
    expect(calls.find((call) => call.method === "or")?.args[0]).toContain("id.lt.7");
  });

  it("survives a client that throws", async () => {
    const supabase = {
      from: () => {
        throw new Error("socket closed");
      },
    } as unknown as SupabaseClient<Database>;
    expect(await loadFeed(supabase, { limit: 60 })).toEqual({ ok: false });
  });
});
