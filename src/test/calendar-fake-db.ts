/**
 * A minimal in-memory stand-in for the Supabase query builder over `calendar_events`.
 * Shared by the calendar service, Agent API, MCP and reminder tests. It knows exactly the builder
 * calls `src/lib/calendar/service.ts` makes: select / insert / update, eq / is / lt / lte / gt /
 * gte, order, limit, single / maybeSingle / await. An insert whose `id` already exists answers a
 * Postgres unique violation (`23505`), like the real primary key.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { CalendarEventRow } from "@/lib/calendar/mail";
import type { Database } from "@/lib/db/types";

type Row = CalendarEventRow;
type Filter = (r: Row) => boolean;
type DbError = { message: string; code?: string };
type Answer = { data: unknown; error: DbError | null };

const asTime = (v: unknown) => (typeof v === "string" ? new Date(v).getTime() : Number(v));

/**
 * `foreignKeys`: the projects and tasks that exist. When given, an insert or update naming any
 * other `project_id` / `task_id` answers a foreign-key violation (`23503`), like the real table.
 */
export function fakeCalendarDb(
  rows: Row[],
  foreignKeys?: { projects: readonly string[]; tasks: readonly string[] },
) {
  const calls: { op: string; patch?: unknown }[] = [];
  class Builder implements PromiseLike<Answer> {
    private op: "select" | "insert" | "update" = "select";
    private payload: Partial<Row> = {};
    private filters: Filter[] = [];
    private sort: { col: keyof Row; asc: boolean } | null = null;
    private max = Infinity;
    select() {
      return this;
    }
    insert(row: Partial<Row>) {
      this.op = "insert";
      this.payload = row;
      return this;
    }
    update(patch: Partial<Row>) {
      this.op = "update";
      this.payload = patch;
      return this;
    }
    eq(col: keyof Row, v: unknown) {
      this.filters.push((r) => r[col] === v);
      return this;
    }
    is(col: keyof Row, v: null) {
      this.filters.push((r) => r[col] === v);
      return this;
    }
    lt(col: keyof Row, v: unknown) {
      this.filters.push((r) => r[col] !== null && asTime(r[col]) < asTime(v));
      return this;
    }
    lte(col: keyof Row, v: unknown) {
      this.filters.push((r) => r[col] !== null && asTime(r[col]) <= asTime(v));
      return this;
    }
    gt(col: keyof Row, v: unknown) {
      this.filters.push((r) => r[col] !== null && asTime(r[col]) > asTime(v));
      return this;
    }
    gte(col: keyof Row, v: unknown) {
      this.filters.push((r) => r[col] !== null && asTime(r[col]) >= asTime(v));
      return this;
    }
    order(col: keyof Row, o: { ascending: boolean }) {
      this.sort = { col, asc: o.ascending };
      return this;
    }
    limit(n: number) {
      this.max = n;
      return this;
    }
    private run(): { rows: Row[]; error: DbError | null } {
      calls.push({ op: this.op, patch: this.payload });
      if (foreignKeys && (this.op === "insert" || this.op === "update")) {
        const { project_id: project, task_id: task } = this.payload;
        if (
          (project != null && !foreignKeys.projects.includes(project)) ||
          (task != null && !foreignKeys.tasks.includes(task))
        ) {
          return {
            rows: [],
            error: { message: "violates foreign key constraint", code: "23503" },
          };
        }
      }
      if (this.op === "insert") {
        if (rows.some((r) => r.id === this.payload.id)) {
          return {
            rows: [],
            error: { message: "duplicate key value violates unique constraint", code: "23505" },
          };
        }
        const now = new Date().toISOString();
        const row = {
          reminded_at: null,
          invite_error: null,
          invite_sent_at: null,
          created_at: now,
          updated_at: now,
          ...this.payload,
        } as Row;
        rows.push(row);
        return { rows: [{ ...row }], error: null };
      }
      const hit = rows.filter((r) => this.filters.every((f) => f(r)));
      if (this.op === "update") {
        for (const r of hit) Object.assign(r, this.payload);
        return { rows: hit.map((r) => ({ ...r })), error: null };
      }
      const sorted = this.sort
        ? [...hit].sort(
            (a, b) =>
              (asTime(a[this.sort!.col]) - asTime(b[this.sort!.col])) * (this.sort!.asc ? 1 : -1),
          )
        : hit;
      return { rows: sorted.slice(0, this.max).map((r) => ({ ...r })), error: null };
    }
    async single(): Promise<Answer> {
      const out = this.run();
      if (out.error) return { data: null, error: out.error };
      return out.rows.length === 1
        ? { data: out.rows[0], error: null }
        : { data: null, error: { message: "not one row" } };
    }
    async maybeSingle(): Promise<Answer> {
      const out = this.run();
      if (out.error) return { data: null, error: out.error };
      return { data: out.rows[0] ?? null, error: null };
    }
    then<A, B>(
      ok?: ((v: Answer) => A | PromiseLike<A>) | null,
      ko?: ((e: unknown) => B | PromiseLike<B>) | null,
    ) {
      const out = this.run();
      return Promise.resolve<Answer>(
        out.error ? { data: null, error: out.error } : { data: out.rows, error: null },
      ).then(ok, ko);
    }
  }
  // The reminders' cron leaves a heartbeat in its own table; the calendar tests do not read it.
  const beat = { upsert: async () => ({ data: null, error: null }) };
  const db = {
    from: (table?: string) => (table === "cron_heartbeats" ? beat : new Builder()),
  } as unknown as SupabaseClient<Database>;
  return { db, calls };
}

/** A scheduled, already-invited event row; override what the test cares about. */
export function calendarRow(over: Partial<Row> = {}): Row {
  const id = over.id ?? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  return {
    id,
    uid: `${id}@app.example.com`,
    sequence: 0,
    title: "Dentista",
    description_md: null,
    location: null,
    starts_at: "2026-12-10T10:00:00.000Z",
    ends_at: "2026-12-10T11:00:00.000Z",
    all_day: false,
    timezone: "Europe/Lisbon",
    remind_at: null,
    reminded_at: null,
    status: "scheduled",
    invite_status: "sent",
    invite_error: null,
    invite_sent_at: "2026-12-07T12:00:00.000Z",
    project_id: null,
    task_id: null,
    created_by: "owner",
    created_at: "2026-12-07T12:00:00.000Z",
    updated_at: "2026-12-07T12:00:00.000Z",
    ...over,
  } as Row;
}
