/** Reads: filters, order, paging, columns and embedded relations over the rows of one visitor. */
import { FOREIGN_KEYS, TABLES } from "./meta.generated";
import {
  parseFilter,
  parseOrder,
  parseSelect,
  parseTree,
  type Condition,
  type OrderTerm,
  type SelectEmbed,
  type SelectField,
} from "./parse";
import { StoreError, unsupported, type Json, type Row } from "./types";
import { columnOf, compareValues, compile, read } from "./values";
import type { Work } from "./work";

/** PostgREST's `max-rows` on Supabase. */
export const MAX_ROWS = 1000;

export type RowSource = (table: string) => readonly Row[];

export type Query = {
  readonly select: readonly SelectField[];
  readonly where: readonly Condition[];
  readonly order: readonly OrderTerm[];
  readonly offset: number;
  readonly limit: number;
};

const count = (name: string, value: string): number => {
  if (!/^\d{1,9}$/.test(value)) throw unsupported(`${name}=${value.slice(0, 20)}`);
  return Number(value);
};

/** Parameters that belong to a write, read by `fetch.ts`. */
const WRITE_PARAMETERS = new Set(["columns", "on_conflict"]);

export function parseQuery(parameters: URLSearchParams): Query {
  const where: Condition[] = [];
  // One count for the whole request, however the conditions are spread over its parameters.
  const tally = { conditions: 0 };
  let select: SelectField[] = [{ kind: "all" }];
  let order: OrderTerm[] = [];
  let offset = 0;
  let limit = MAX_ROWS;
  for (const [name, value] of parameters) {
    if (WRITE_PARAMETERS.has(name)) continue;
    if (name === "select") select = value === "" ? select : parseSelect(value);
    else if (name === "order") order = parseOrder(value);
    else if (name === "offset") offset = count(name, value);
    else if (name === "limit") limit = Math.min(MAX_ROWS, count(name, value));
    else if (name === "or" || name === "and") where.push(parseTree(name, value, tally));
    else if (name === "not.or" || name === "not.and") {
      where.push(parseTree(name.slice(4) as "or" | "and", value, tally, true));
    } else if (/^[a-z_]+\./.test(name)) {
      // `projects.name=eq.x`: a filter, order or limit on an embedded relation.
      throw unsupported(`the parameter "${name.slice(0, 60)}" on an embedded relation`);
    } else where.push(parseFilter(name, value, tally));
  }
  return { select, where, order, offset, limit };
}

export function filterRows(
  table: string,
  rows: readonly Row[],
  where: readonly Condition[],
  work: Work,
): readonly Row[] {
  return where.length === 0 ? rows : rows.filter(compile(table, where, work));
}

function sortRows(
  table: string,
  rows: readonly Row[],
  order: readonly OrderTerm[],
  work: Work,
): readonly Row[] {
  if (order.length === 0) return rows;
  for (const term of order) columnOf(table, term.path.column);
  return [...rows].sort((a, b) => {
    for (const term of order) {
      const left = read(a, term.path);
      const right = read(b, term.path);
      // A comparison ends with the shorter text at the latest.
      const text = Math.min(work.measure(left), work.measure(right));
      work.spend(10 + term.path.keys.length + 2 * text);
      if (left === null && right === null) continue;
      if (left === null) return term.nullsFirst ? -1 : 1;
      if (right === null) return term.nullsFirst ? 1 : -1;
      const compared = compareValues(table, term.path, left, right);
      if (compared !== 0) return term.descending ? -compared : compared;
    }
    return 0;
  });
}

type Relation = {
  readonly many: boolean;
  /** Column of the row being embedded into, and of the embedded rows, that must be equal. */
  readonly local: string;
  readonly remote: string;
};

/** The one foreign key between the two tables, in either direction (or the one `!hint` names). */
function relationBetween(table: string, embed: SelectEmbed): Relation {
  const { target, hint } = embed;
  if (!Object.hasOwn(TABLES, target)) {
    throw new StoreError(400, "PGRST200", `no relationship between ${table} and ${target}`, {
      fault: true,
    });
  }
  const named = (key: { name: string; column: string }): boolean =>
    hint === null || key.name === hint || key.column === hint;
  const out = FOREIGN_KEYS.filter((k) => k.table === table && k.target === target && named(k));
  const back = FOREIGN_KEYS.filter((k) => k.table === target && k.target === table && named(k));
  const relations: Relation[] = [
    ...out.map((k) => ({ many: false, local: k.column, remote: k.targetColumn })),
    ...back.map((k) => ({ many: k.oneToOne !== true, local: k.targetColumn, remote: k.column })),
  ];
  const [only] = relations;
  if (only === undefined || relations.length > 1) {
    throw new StoreError(
      400,
      only === undefined ? "PGRST200" : "PGRST201",
      `demo store: ${relations.length} relationships between ${table} and ${target}`,
      { fault: true },
    );
  }
  return only;
}

type Projection = (row: Row) => Row | null;

const isCount = (embed: SelectEmbed): boolean =>
  embed.fields.length === 1 &&
  embed.fields[0]?.kind === "column" &&
  embed.fields[0].path.column === "count" &&
  !Object.hasOwn(TABLES[embed.target]?.columns ?? {}, "count");

/** Compiles a select list once; the projection returns null for a row an `!inner` embed drops. */
export function projection(
  table: string,
  fields: readonly SelectField[],
  source: RowSource,
  work: Work,
): Projection {
  type Step = (row: Row, out: Record<string, Json>) => boolean;
  const steps = fields.map((field): Step => {
    if (field.kind === "all") {
      return (row, out) => {
        for (const name of Object.keys(row)) {
          const value = row[name] as Json;
          work.cell(name, value);
          out[name] = value;
        }
        return true;
      };
    }
    if (field.kind === "column") {
      columnOf(table, field.path.column);
      return (row, out) => {
        const value = read(row, field.path);
        work.spend(field.path.keys.length);
        work.cell(field.output, value);
        out[field.output] = value;
        return true;
      };
    }
    const relation = relationBetween(table, field);
    const counting = isCount(field);
    const inner = counting ? null : projection(field.target, field.fields, source, work);
    // Indexed by the joined column, so an embed costs one pass over the related table.
    let index: Map<Json, Row[]> | undefined;
    const related = (key: Json): readonly Row[] => {
      if (key === null) return [];
      if (index === undefined) {
        index = new Map();
        const rows = source(field.target);
        work.spend(10 * rows.length);
        for (const row of rows) {
          const value = row[relation.remote] ?? null;
          const bucket = index.get(value);
          if (bucket === undefined) index.set(value, [row]);
          else bucket.push(row);
        }
      }
      return index.get(key) ?? [];
    };
    return (row, out) => {
      work.spend(5);
      const matches = related(row[relation.local] ?? null);
      if (inner === null) {
        out[field.output] = [{ count: matches.length }];
        return true;
      }
      const projected = matches.map(inner).filter((r): r is Row => r !== null);
      out[field.output] = relation.many ? (projected as Json[]) : ((projected[0] as Json) ?? null);
      return !field.inner || projected.length > 0;
    };
  });
  return (row) => {
    work.row();
    const out: Record<string, Json> = {};
    return steps.every((step) => step(row, out)) ? out : null;
  };
}

export type Page = {
  readonly rows: readonly Row[];
  /** Rows the filters match, before paging. */
  readonly total: number;
};

export function runQuery(table: string, query: Query, source: RowSource, work: Work): Page {
  const project = projection(table, query.select, source, work);
  const kept = filterRows(table, source(table), query.where, work);
  const found = sortRows(table, kept, query.order, work);
  const hasInner = query.select.some((field) => field.kind === "embed" && field.inner);
  if (hasInner) {
    const joined = found.map(project).filter((row): row is Row => row !== null);
    return { rows: joined.slice(query.offset, query.offset + query.limit), total: joined.length };
  }
  const page = found.slice(query.offset, query.offset + query.limit);
  return { rows: page.map((row) => project(row) as Row), total: found.length };
}
