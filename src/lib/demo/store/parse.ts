/**
 * The part of PostgREST's URL syntax the app uses, parsed into plain objects. Anything else is an
 * error, never a filter that quietly matches everything.
 */
import { StoreError, tooMuch, unsupported } from "./types";

/* ---------------------------------------- select ---------------------------------------- */

export type SelectColumn = {
  readonly kind: "column";
  readonly path: ColumnPath;
  readonly output: string;
};
export type SelectEmbed = {
  readonly kind: "embed";
  readonly target: string;
  readonly hint: string | null;
  readonly inner: boolean;
  readonly output: string;
  readonly fields: readonly SelectField[];
};
export type SelectField = { readonly kind: "all" } | SelectColumn | SelectEmbed;

/** `detail->>summary` → column `detail`, keys `["summary"]`, as text. */
export type ColumnPath = {
  readonly column: string;
  readonly keys: readonly string[];
  readonly asText: boolean;
};

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

export function parsePath(text: string): ColumnPath {
  const [column = "", ...rest] = text.split(/->>?/);
  if (!IDENTIFIER.test(column)) throw unsupported(`the column expression "${text}"`);
  const keys = rest.map((key) => key.replace(/^"(.*)"$/, "$1"));
  if (keys.some((key) => key === "")) throw unsupported(`the column expression "${text}"`);
  const lastArrow = text.lastIndexOf("->");
  return { column, keys, asText: keys.length > 0 && text.startsWith("->>", lastArrow) };
}

/** Splits on commas outside parentheses and double quotes. */
export function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let current = "";
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] as string;
    if (quoted && char === "\\") {
      current += char + (text[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (char === '"') quoted = !quoted;
    if (!quoted && char === "(") depth += 1;
    if (!quoted && char === ")") depth -= 1;
    if (!quoted && depth === 0 && char === ",") {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (quoted || depth !== 0) throw parseError(text);
  if (current !== "" || parts.length > 0) parts.push(current);
  return parts;
}

const parseError = (text: string): StoreError =>
  new StoreError(400, "PGRST100", `demo store: could not parse "${text.slice(0, 200)}"`, {
    fault: true,
  });

/**
 * What one request may ask for. An embed multiplies the rows of the answer, so `a(b(a(b(…))))` grows
 * without end; the app itself nests three deep with at most five embeds (`coverage.test.ts` checks
 * every select list in the code against these).
 */
export const MAX_EMBED_DEPTH = 3;
export const MAX_EMBEDS = 8;
export const MAX_FIELDS = 150;
const MAX_CONDITION_DEPTH = 4;
const MAX_CONDITIONS = 200;
const MAX_ORDER_TERMS = 8;

type Tally = { embeds: number; fields: number };

export const parseSelect = (text: string): SelectField[] =>
  parseFields(text.replace(/\s+/g, ""), 0, { embeds: 0, fields: 0 });

function parseFields(text: string, depth: number, tally: Tally): SelectField[] {
  const parts = splitTop(text).filter((part) => part !== "");
  tally.fields += parts.length;
  if (tally.fields > MAX_FIELDS) throw tooMuch("too many columns");
  return parts.map((part) => parseField(part, depth, tally));
}

function parseField(part: string, depth: number, tally: Tally): SelectField {
  if (part === "*") return { kind: "all" };
  const open = part.indexOf("(");
  const head = open === -1 ? part : part.slice(0, open);
  if (head.includes("::")) throw unsupported(`the cast in "${part}"`);
  const colon = head.indexOf(":");
  const alias = colon === -1 ? null : head.slice(0, colon);
  const name = colon === -1 ? head : head.slice(colon + 1);
  if (alias !== null && !IDENTIFIER.test(alias)) throw parseError(part);

  if (open !== -1) {
    if (!part.endsWith(")")) throw parseError(part);
    tally.embeds += 1;
    if (depth >= MAX_EMBED_DEPTH) throw tooMuch("embedded relations nested too deep");
    if (tally.embeds > MAX_EMBEDS) throw tooMuch("too many embedded relations");
    const [target = "", ...modifiers] = name.split("!");
    if (!IDENTIFIER.test(target)) throw parseError(part);
    const hints = modifiers.filter((m) => m !== "inner" && m !== "left");
    if (hints.length > 1) throw parseError(part);
    return {
      kind: "embed",
      target,
      hint: hints[0] ?? null,
      inner: modifiers.includes("inner"),
      output: alias ?? target,
      fields: parseFields(part.slice(open + 1, -1), depth + 1, tally),
    };
  }
  const path = parsePath(name);
  // PostgREST names a JSON path after its last key.
  return { kind: "column", path, output: alias ?? path.keys.at(-1) ?? path.column };
}

/* ---------------------------------------- filters ---------------------------------------- */

export const OPERATORS = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "like",
  "ilike",
  "in",
  "is",
  "cs",
] as const;
export type Operator = (typeof OPERATORS)[number];

export type Condition =
  | {
      readonly kind: "test";
      readonly path: ColumnPath;
      readonly operator: Operator;
      readonly value: string;
      readonly negate: boolean;
    }
  | {
      readonly kind: "and" | "or";
      readonly negate: boolean;
      readonly conditions: readonly Condition[];
    };

const unquote = (value: string): string =>
  /^".*"$/s.test(value) ? value.slice(1, -1).replace(/\\(.)/gs, "$1") : value;

/** Conditions of one request so far: nested ones, repeated parameters and all. */
export type ConditionTally = { conditions: number };

function countCondition(tally: ConditionTally): void {
  tally.conditions += 1;
  if (tally.conditions > MAX_CONDITIONS) throw tooMuch("too many conditions");
}

function parseTest(
  column: string,
  expression: string,
  tally: ConditionTally,
  inTree: boolean,
): Condition {
  countCondition(tally);
  let rest = expression;
  const negate = rest.startsWith("not.");
  if (negate) rest = rest.slice(4);
  const dot = rest.indexOf(".");
  const operator = dot === -1 ? rest : rest.slice(0, dot);
  if (dot === -1 || !(OPERATORS as readonly string[]).includes(operator)) {
    throw unsupported(`the filter operator "${operator.slice(0, 40)}" (column ${column})`);
  }
  const raw = rest.slice(dot + 1);
  return {
    kind: "test",
    path: parsePath(column),
    operator: operator as Operator,
    // Only inside or=(…) are values quoted; a plain `?name=eq."x"` compares with the quotes.
    value: inTree && operator !== "in" && operator !== "cs" ? unquote(raw) : raw,
    negate,
  };
}

/** `?deadline_at=lt.2026-01-01` */
export const parseFilter = (
  column: string,
  expression: string,
  tally: ConditionTally = { conditions: 0 },
): Condition => parseTest(column, expression, tally, false);

/** `?or=(status.not.in.(done,cancelled),updated_at.gte.2026-01-01)` */
export function parseTree(
  kind: "and" | "or",
  text: string,
  tally: ConditionTally,
  negate = false,
  depth = 1,
): Condition {
  countCondition(tally);
  if (!text.startsWith("(") || !text.endsWith(")")) throw parseError(text);
  if (depth > MAX_CONDITION_DEPTH) throw tooMuch("conditions nested too deep");
  const conditions = splitTop(text.slice(1, -1)).map((part): Condition => {
    const nested = /^(not\.)?(and|or)(\(.*\))$/s.exec(part);
    if (nested) {
      const [, not, inner, list = ""] = nested;
      return parseTree(inner as "and" | "or", list, tally, not !== undefined, depth + 1);
    }
    const dot = part.indexOf(".");
    if (dot <= 0) throw parseError(part);
    return parseTest(part.slice(0, dot), part.slice(dot + 1), tally, true);
  });
  if (conditions.length === 0) throw parseError(text);
  return { kind, negate, conditions };
}

/** The items of an `in.(…)` list, unquoted. */
export function parseList(value: string): string[] {
  if (!value.startsWith("(") || !value.endsWith(")")) throw parseError(value);
  const inner = value.slice(1, -1);
  return inner === "" ? [] : splitTop(inner).map(unquote);
}

/** A `cs.` operand: an array literal `{a,"b c"}` or a JSON value. */
export function parseContains(value: string): { array: string[] } | { json: unknown } {
  const inner = /^\{(.*)\}$/s.exec(value)?.[1];
  // `{"a":1}` is JSON, `{"a","b"}` is an array literal.
  if (inner !== undefined && !/^\s*"(?:[^"\\]|\\.)*"\s*:/s.test(inner)) {
    return { array: inner === "" ? [] : splitTop(inner).map(unquote) };
  }
  try {
    return { json: JSON.parse(value) as unknown };
  } catch {
    throw parseError(value);
  }
}

/* ---------------------------------------- order ---------------------------------------- */

export type OrderTerm = {
  readonly path: ColumnPath;
  readonly descending: boolean;
  readonly nullsFirst: boolean;
};

export function parseOrder(text: string): OrderTerm[] {
  const terms = text.split(",");
  if (terms.length > MAX_ORDER_TERMS) throw tooMuch("too many columns to sort by");
  return terms.map((term) => {
    const [column = "", ...modifiers] = term.split(".");
    if (modifiers.some((m) => !["asc", "desc", "nullsfirst", "nullslast"].includes(m))) {
      throw parseError(text);
    }
    const descending = modifiers.includes("desc");
    return {
      path: parsePath(column),
      descending,
      nullsFirst:
        modifiers.includes("nullsfirst") || (descending && !modifiers.includes("nullslast")),
    };
  });
}
