/** Column values: how they are read from input, compared and matched, by the column's kind. */
import { ENUMS, TABLES, type ColumnMeta } from "./meta.generated";
import { parseContains, parseList, type ColumnPath, type Condition } from "./parse";
import { StoreError, unsupported, type Json, type Row } from "./types";
import type { Work } from "./work";

export function columnOf(table: string, name: string): ColumnMeta {
  const meta = TABLES[table];
  const column =
    meta === undefined || !Object.hasOwn(meta.columns, name) ? undefined : meta.columns[name];
  if (column === undefined) {
    throw new StoreError(400, "42703", `column ${table}.${name} does not exist`, { fault: true });
  }
  return column;
}

/** `2026-01-02T03:04:05.67+00:00`, the way PostgREST prints a timestamptz. */
export function timestampText(ms: number): string {
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 19)}${iso.slice(19, 23).replace(/\.?0+$/, "")}+00:00`;
}

const invalid = (column: string): StoreError =>
  new StoreError(400, "22P02", `invalid input syntax for column "${column}"`);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `types.ts` calls a uuid "string"; these are the names the schema gives them. */
export const isUuidColumn = (table: string, name: string): boolean =>
  (name === "id" || /_id$/.test(name) || name === "superseded_by") &&
  TABLES[table]?.columns[name]?.kind === "string" &&
  ![
    "gateway_key_id",
    "client_session_id",
    "external_id",
    "mail_message_id",
    "message_id",
    "request_id",
    "bucket_id",
    "telegram_chat_id",
    "telegram_message_id",
    "hermes_session_id",
    "hermes_run_id",
  ].includes(name);

/** A value being written, checked against the column and normalised to what a read returns. */
export function coerce(table: string, name: string, value: Json | undefined): Json {
  const column = columnOf(table, name);
  if (value === null || value === undefined) return null;
  switch (column.kind) {
    case "number": {
      const number = typeof value === "number" ? value : Number(value);
      if (typeof value === "object" || typeof value === "boolean" || !Number.isFinite(number)) {
        throw invalid(name);
      }
      return number;
    }
    case "boolean":
      if (typeof value !== "boolean") throw invalid(name);
      return value;
    case "timestamp": {
      const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
      if (!Number.isFinite(ms)) throw invalid(name);
      return timestampText(ms);
    }
    case "date":
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value)) throw invalid(name);
      return value.slice(0, 10);
    case "enum":
      if (typeof value !== "string" || !ENUMS[column.enumName ?? ""]?.includes(value)) {
        throw invalid(name);
      }
      return value;
    case "array":
      if (!Array.isArray(value)) throw invalid(name);
      return value;
    case "json":
      return value;
    default:
      if (typeof value === "object") throw invalid(name);
      if (isUuidColumn(table, name) && !UUID.test(String(value))) throw invalid(name);
      return String(value);
  }
}

export function read(row: Row, path: ColumnPath): Json {
  let value: Json | undefined = row[path.column];
  for (const key of path.keys) {
    if (Array.isArray(value)) value = value[Number(key)];
    else if (typeof value === "object" && value !== null) {
      value = Object.hasOwn(value, key) ? value[key] : undefined;
    } else value = undefined;
  }
  if (value === undefined || value === null) return null;
  if (path.asText && typeof value !== "string") return JSON.stringify(value);
  return value;
}

const collator = new Intl.Collator("en", { sensitivity: "variant" });

/** A sortable form of a non-null value: numbers, instants and enum positions compare as numbers. */
function rank(column: ColumnMeta, path: ColumnPath, value: Json | string): number | string {
  if (path.keys.length > 0) return typeof value === "number" ? value : String(value);
  switch (column.kind) {
    case "number":
      return Number(value);
    case "boolean":
      return String(value) === "true" ? 1 : 0;
    case "timestamp":
      return Date.parse(String(value));
    case "enum":
      return ENUMS[column.enumName ?? ""]?.indexOf(String(value)) ?? -1;
    default:
      return typeof value === "object" ? JSON.stringify(value) : String(value);
  }
}

const compareRanks = (a: number | string, b: number | string): number =>
  typeof a === "number" && typeof b === "number"
    ? a - b
    : collator.compare(String(a), String(b)) || (String(a) < String(b) ? -1 : a === b ? 0 : 1);

export function compareValues(table: string, path: ColumnPath, a: Json, b: Json): number {
  const column = columnOf(table, path.column);
  return compareRanks(rank(column, path, a), rank(column, path, b));
}

/** One UTF-16 unit of a pattern, or one of the two wildcards. */
const ANY = -1;
const ONE = -2;

/** `%`, `_` and PostgREST's `*`; a backslash makes the next character literal. */
function likeTokens(pattern: string, fold: (text: string) => string): number[] {
  const tokens: number[] = [];
  const literal = (char: string): void => {
    const folded = fold(char);
    for (let i = 0; i < folded.length; i += 1) tokens.push(folded.charCodeAt(i));
  };
  const chars = [...pattern];
  for (let i = 0; i < chars.length; i += 1) {
    const char = chars[i] as string;
    if (char === "%" || char === "*") tokens.push(ANY);
    else if (char === "_") tokens.push(ONE);
    else if (char === "\\" && i + 1 < chars.length) {
      i += 1;
      literal(chars[i] as string);
    } else literal(char);
  }
  return tokens;
}

/** Whether the unit at `at` starts a character of two units (an emoji, say). */
const isPair = (text: string, at: number): boolean =>
  (text.charCodeAt(at) & 0xfc00) === 0xd800 && (text.charCodeAt(at + 1) & 0xfc00) === 0xdc00;

/**
 * LIKE / ILIKE. Matched by hand, not with a regular expression: the pattern comes from a visitor,
 * and `%a%a%a…` would make a backtracking engine spin. This is at most text × pattern steps,
 * each charged to the request's `work`.
 */
export function likeMatcher(
  pattern: string,
  ignoreCase: boolean,
  work: Work,
): (text: string) => boolean {
  const fold = (text: string): string => (ignoreCase ? text.toLowerCase() : text);
  const tokens = likeTokens(pattern, fold);
  return (raw) => {
    work.spend(raw.length);
    const text = fold(raw);
    let t = 0;
    let p = 0;
    let star = -1;
    let resume = 0;
    // Counted here and charged in lots: a call for every step would cost more than the step.
    let steps = 0;
    while (t < text.length) {
      steps += 1;
      if (steps === 4096) {
        work.spend(steps);
        steps = 0;
      }
      const token = tokens[p];
      if (token === ANY) {
        star = p;
        resume = t;
        p += 1;
      } else if (token === ONE) {
        p += 1;
        t += isPair(text, t) ? 2 : 1;
      } else if (token !== undefined && token === text.charCodeAt(t)) {
        p += 1;
        t += 1;
      } else if (star !== -1) {
        p = star + 1;
        resume += 1;
        t = resume;
      } else {
        work.spend(steps);
        return false;
      }
    }
    work.spend(steps);
    while (tokens[p] === ANY) p += 1;
    return p === tokens.length;
  };
}

type Predicate = (row: Row) => boolean;

/** SQL's three-valued logic: a comparison with null is unknown (`null`), and so is its negation. */
type Truth = (row: Row) => boolean | null;

function compileTest(table: string, test: Extract<Condition, { kind: "test" }>, work: Work): Truth {
  const { path, operator, value } = test;
  /** The value a condition looks at, paid for by its length: it is about to be read through. */
  const look = (row: Row): Json => {
    const actual = read(row, path);
    work.spend(10 + path.keys.length + work.measure(actual));
    return actual;
  };
  const column = columnOf(table, path.column);
  if (operator === "is") {
    if (!["null", "true", "false"].includes(value)) throw unsupported(`"is.${value.slice(0, 20)}"`);
    return (row) => {
      const actual = look(row);
      return value === "null" ? actual === null : String(actual) === value;
    };
  }
  if (operator === "like" || operator === "ilike") {
    if (value.length > 500) throw new StoreError(400, "54000", "pattern too long");
    const matches = likeMatcher(value, operator === "ilike", work);
    return (row) => {
      const actual = look(row);
      return actual === null ? null : matches(String(actual));
    };
  }
  if (operator === "cs") {
    const wanted = parseContains(value);
    return (row) => {
      const actual = look(row);
      if (actual === null) return null;
      if ("array" in wanted) {
        if (!Array.isArray(actual)) return false;
        work.spend(wanted.array.length);
        const have = new Set(actual.map(String));
        return wanted.array.every((item) => have.has(item));
      }
      return containsJson(actual, wanted.json as Json, work);
    };
  }
  const parseOperand = (text: string): number | string => {
    if (path.keys.length === 0) {
      if (column.kind === "array") {
        const parsed = parseContains(text);
        return JSON.stringify("array" in parsed ? parsed.array : parsed.json);
      }
      if (column.kind === "boolean" && !/^(true|false)$/.test(text)) throw invalid(path.column);
      if (column.kind === "boolean") return text === "true" ? 1 : 0;
      return rank(column, path, coerce(table, path.column, text));
    }
    return text;
  };
  if (operator === "in") {
    const wanted = new Set(parseList(value).map(parseOperand));
    return (row) => {
      const actual = look(row);
      return actual === null ? null : wanted.has(rank(column, path, actual));
    };
  }
  const operand = parseOperand(value);
  return (row) => {
    const actual = look(row);
    if (actual === null) return null;
    const left = path.keys.length > 0 ? String(actual) : rank(column, path, actual);
    if (operator === "eq") return left === operand;
    if (operator === "neq") return left !== operand;
    const order = compareRanks(left, operand);
    if (operator === "gt") return order > 0;
    if (operator === "gte") return order >= 0;
    if (operator === "lt") return order < 0;
    return order <= 0;
  };
}

/** `@>` on jsonb: every key and element of `wanted` is in `actual`. */
function containsJson(actual: Json, wanted: Json, work: Work): boolean {
  work.spend(5);
  if (Array.isArray(wanted)) {
    return (
      Array.isArray(actual) && wanted.every((w) => actual.some((a) => containsJson(a, w, work)))
    );
  }
  if (typeof wanted === "object" && wanted !== null) {
    if (typeof actual !== "object" || actual === null || Array.isArray(actual)) return false;
    return Object.entries(wanted).every(
      ([key, w]) => Object.hasOwn(actual, key) && containsJson(actual[key] as Json, w, work),
    );
  }
  return actual === wanted;
}

function compileTruth(table: string, condition: Condition, work: Work): Truth {
  const inner: Truth =
    condition.kind === "test"
      ? compileTest(table, condition, work)
      : combine(
          condition.kind,
          condition.conditions.map((c) => compileTruth(table, c, work)),
        );
  if (!condition.negate) return inner;
  return (row) => {
    const truth = inner(row);
    return truth === null ? null : !truth;
  };
}

function combine(kind: "and" | "or", parts: readonly Truth[]): Truth {
  const decisive = kind === "or";
  return (row) => {
    let unknown = false;
    for (const part of parts) {
      const truth = part(row);
      if (truth === decisive) return decisive;
      if (truth === null) unknown = true;
    }
    return unknown ? null : !decisive;
  };
}

/** The rows a WHERE clause keeps: only those for which every condition is true, not unknown. */
export function compile(table: string, conditions: readonly Condition[], work: Work): Predicate {
  const parts = conditions.map((condition) => compileTruth(table, condition, work));
  return (row) => {
    work.spend(1);
    return parts.every((part) => part(row) === true);
  };
}
