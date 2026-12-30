/**
 * Inserts, updates, upserts and deletes in a visitor's sandbox, with what Postgres would add:
 * defaults, not-null, unique and foreign keys, `updated_at`, the task and phase triggers, and
 * cascades. One statement is all or nothing.
 */
import { randomUUID } from "node:crypto";

import { TABLES } from "./meta.generated";
import type { Condition } from "./parse";
import { filterRows } from "./query";
import type { PersonRules } from "./rules";
import type { Sandbox, TableChange } from "./sandbox";
import {
  cascades,
  DEFAULTS,
  keysFrom,
  keysTo,
  NOW_COLUMNS,
  primaryKey,
  TABLE_ACCESS,
  UNIQUE_KEYS,
  type TableAccess,
  type UniqueKey,
} from "./schema";
import { StoreError, type Json, type Row } from "./types";
import { coerce, columnOf, timestampText } from "./values";
import type { Work } from "./work";

type Input = Readonly<Record<string, Json | undefined>>;

const keyOf = (row: Row, columns: readonly string[]): string =>
  JSON.stringify(columns.map((column) => row[column] ?? null));

/** One statement: collects the new state of every table it touches, then commits it whole. */
class Statement {
  private readonly tables = new Map<string, { rows: Row[]; written: Set<Row> }>();
  readonly now: string;

  /** How the rows that the triggers write name whoever did it. */
  readonly actor: string | null;

  constructor(
    private readonly sandbox: Sandbox,
    now: number,
    private readonly work: Work,
    rules?: PersonRules,
  ) {
    this.now = timestampText(now);
    this.actor = rules?.actor ?? null;
  }

  rows(table: string): readonly Row[] {
    return this.tables.get(table)?.rows ?? this.sandbox.rows(table);
  }

  private open(table: string): { rows: Row[]; written: Set<Row> } {
    let state = this.tables.get(table);
    if (state === undefined) {
      this.work.spend(this.sandbox.rows(table).length);
      state = { rows: [...this.sandbox.rows(table)], written: new Set() };
      this.tables.set(table, state);
    }
    return state;
  }

  add(table: string, row: Row): void {
    const state = this.open(table);
    state.rows.push(row);
    state.written.add(row);
  }

  replace(table: string, before: Row, after: Row): void {
    const state = this.open(table);
    this.work.spend(50 + state.rows.length);
    state.rows[state.rows.indexOf(before)] = after;
    state.written.delete(before);
    state.written.add(after);
  }

  remove(table: string, row: Row): void {
    const state = this.open(table);
    this.work.spend(50 + state.rows.length);
    const index = state.rows.indexOf(row);
    if (index === -1) return;
    state.rows.splice(index, 1);
    state.written.delete(row);
    for (const key of keysTo(table)) {
      const value = row[key.targetColumn];
      this.work.spend(this.rows(key.table).length);
      for (const child of this.rows(key.table).filter((r) => r[key.column] === value)) {
        if (cascades(key)) this.remove(key.table, child);
        else this.replace(key.table, child, { ...child, [key.column]: null });
      }
    }
  }

  nextId(table: string): number {
    return this.sandbox.nextId(table);
  }

  commit(): void {
    const changes = new Map<string, TableChange>();
    for (const [table, state] of this.tables) {
      for (const row of state.written) this.check(table, row, state.rows);
      changes.set(table, {
        before: this.sandbox.rows(table),
        rows: state.rows,
        written: [...state.written],
      });
    }
    this.sandbox.commit(changes);
  }

  /** Not-null, unique and foreign keys of one new or changed row. */
  private check(table: string, row: Row, rows: readonly Row[]): void {
    for (const [name, column] of Object.entries(TABLES[table]?.columns ?? {})) {
      if (!column.nullable && (row[name] ?? null) === null) {
        throw new StoreError(400, "23502", `null value in column "${name}" of "${table}"`);
      }
    }
    const uniques = [
      { name: `${table}_pkey`, columns: primaryKey(table), foldCase: false, where: undefined },
      ...(UNIQUE_KEYS[table] ?? []),
    ];
    for (const {
      name,
      columns,
      foldCase,
      where,
      nullsCollide,
    } of uniques as readonly UniqueKey[]) {
      const applies = (r: Row): boolean =>
        (nullsCollide === true || columns.every((column) => (r[column] ?? null) !== null)) &&
        (where?.(r) ?? true);
      if (!applies(row)) continue;
      const normal = (r: Row): string => {
        const key = keyOf(r, columns);
        return foldCase === true ? key.toLowerCase().replace(/^\["\s+|\s+"\]$/g, "") : key;
      };
      const mine = normal(row);
      this.work.spend(30 * rows.length);
      if (rows.some((other) => other !== row && applies(other) && normal(other) === mine)) {
        throw new StoreError(
          409,
          "23505",
          `duplicate key value violates unique constraint "${name}"`,
        );
      }
    }
    for (const key of keysFrom(table)) {
      const value = row[key.column] ?? null;
      if (value === null) continue;
      this.work.spend(this.rows(key.target).length);
      if (!this.rows(key.target).some((r) => r[key.targetColumn] === value)) {
        throw new StoreError(409, "23503", `"${table}" violates foreign key "${key.name}"`);
      }
    }
  }
}

function build(statement: Statement, table: string, input: Input): Row {
  const row: Record<string, Json> = {};
  const defaults = DEFAULTS[table] ?? {};
  for (const [name, column] of Object.entries(TABLES[table]?.columns ?? {})) {
    if (input[name] !== undefined) row[name] = coerce(table, name, input[name]);
    else if (Object.hasOwn(defaults, name)) row[name] = defaults[name] as Json;
    else if (name === "id")
      row[name] = column.kind === "number" ? statement.nextId(table) : randomUUID();
    else if (
      ((name === "created_at" || name === "updated_at") && !column.nullable) ||
      NOW_COLUMNS[table]?.includes(name)
    ) {
      row[name] = statement.now;
    } else row[name] = null;
  }
  return row;
}

/** The triggers of `supabase/migrations` that a visitor would notice. */
function change(statement: Statement, table: string, before: Row, input: Input): Row {
  const after: Record<string, Json> = { ...before };
  for (const [name, value] of Object.entries(input)) {
    if (value !== undefined) after[name] = coerce(table, name, value);
  }
  if ("updated_at" in after) after.updated_at = statement.now;
  if (table === "tasks" && after.status !== before.status) {
    if (after.status === "in_progress") after.started_at ??= statement.now;
    if (after.status === "done") after.completed_at ??= statement.now;
    else if (before.status === "done") after.completed_at = null;
    addRow(statement, "task_events", {
      task_id: before.id as Json,
      type: "status",
      actor: statement.actor ?? "system",
      payload: { from: before.status as Json, to: after.status as Json },
    });
  }
  if (table === "projects") {
    const phaseChanged = after.phase !== before.phase;
    if (phaseChanged || after.phase_note !== before.phase_note) {
      after.phase_updated_at = statement.now;
      after.phase_updated_by = statement.actor ?? "owner";
    }
    if (phaseChanged) {
      addRow(statement, "project_phase_history", {
        project_id: before.id as Json,
        from_phase: before.phase as Json,
        to_phase: after.phase as Json,
        note: after.phase_note as Json,
        actor: statement.actor ?? "owner",
      });
    }
  }
  return after;
}

function addRow(statement: Statement, table: string, input: Input): Row {
  const row = build(statement, table, input);
  statement.add(table, row);
  return row;
}

const MAX_ROWS_PER_WRITE = 200;

const refusedRow = (table: string): StoreError =>
  new StoreError(403, "42501", `new row violates row-level security policy for table "${table}"`);

function checkInput(table: string, inputs: readonly unknown[]): asserts inputs is readonly Input[] {
  if (inputs.length > MAX_ROWS_PER_WRITE) throw new StoreError(413, "54000", "too many rows");
  for (const input of inputs) {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new StoreError(400, "PGRST102", "the body must be an object or a list of objects");
    }
    for (const name of Object.keys(input)) columnOf(table, name);
  }
}

export type InsertOptions = {
  readonly onConflict?: readonly string[];
  readonly resolution?: "merge" | "ignore";
};

export function insertRows(
  sandbox: Sandbox,
  table: string,
  inputs: readonly unknown[],
  options: InsertOptions,
  now: number,
  work: Work,
  rules?: PersonRules,
): readonly Row[] {
  checkInput(table, inputs);
  const statement = new Statement(sandbox, now, work, rules);
  const result: Row[] = [];
  const conflict = options.onConflict ?? primaryKey(table);
  for (const sent of inputs) {
    if (options.resolution !== undefined) work.spend(10 * statement.rows(table).length);
    const input = rules?.insert(table, sent) ?? sent;
    const row = build(statement, table, input);
    const key = keyOf(row, conflict);
    const existing =
      options.resolution === undefined
        ? undefined
        : statement.rows(table).find((other) => keyOf(other, conflict) === key);
    if (existing === undefined) {
      rules?.check("insert", table, row);
      statement.add(table, row);
      result.push(row);
    } else if (options.resolution === "merge") {
      if (rules?.touches("update", table)(existing) === false) throw refusedRow(table);
      const merged = change(
        statement,
        table,
        existing,
        rules?.update(table, existing, sent) ?? sent,
      );
      rules?.check("update", table, merged, existing);
      statement.replace(table, existing, merged);
      result.push(merged);
    }
  }
  statement.commit();
  return result;
}

export function updateRows(
  sandbox: Sandbox,
  table: string,
  where: readonly Condition[],
  input: unknown,
  now: number,
  work: Work,
  rules?: PersonRules,
): readonly Row[] {
  checkInput(table, [input]);
  if (where.length === 0) throw new StoreError(400, "21000", "UPDATE requires a WHERE clause");
  const statement = new Statement(sandbox, now, work, rules);
  const found = filterRows(table, statement.rows(table), where, work);
  const changes: [Row, Row][] = [];
  const result = (rules === undefined ? found : found.filter(rules.touches("update", table))).map(
    (before) => {
      const after = change(
        statement,
        table,
        before,
        rules?.update(table, before, input as Input) ?? (input as Input),
      );
      rules?.check("update", table, after, before);
      statement.replace(table, before, after);
      changes.push([before, after]);
      return after;
    },
  );
  if (rules !== undefined && table === "tasks") {
    for (const event of rules.bin(changes)) addRow(statement, "task_events", event);
  }
  if (result.length > 0) statement.commit();
  return result;
}

export function deleteRows(
  sandbox: Sandbox,
  table: string,
  where: readonly Condition[],
  now: number,
  work: Work,
  rules?: PersonRules,
): readonly Row[] {
  if (where.length === 0) throw new StoreError(400, "21000", "DELETE requires a WHERE clause");
  const statement = new Statement(sandbox, now, work, rules);
  const matched = filterRows(table, statement.rows(table), where, work);
  const found = rules === undefined ? matched : matched.filter(rules.touches("delete", table));
  for (const row of found) statement.remove(table, row);
  if (found.length > 0) statement.commit();
  return found;
}

export const accessOf = (table: string): TableAccess => {
  const access = TABLE_ACCESS.get(table);
  if (access === undefined) {
    throw new StoreError(404, "42P01", `relation "public.${table}" does not exist`, {
      fault: true,
    });
  }
  return access;
};
