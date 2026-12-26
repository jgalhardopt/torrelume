/**
 * Writes `meta.generated.ts` from `src/lib/db/types.ts`: every table and view with its columns,
 * kinds and enums, plus the foreign keys. The demo store answers PostgREST requests from it, so a
 * schema change reaches the demo by running:
 *
 *   node src/lib/demo/store/generate-meta.mjs          (writes the file)
 *   node src/lib/demo/store/generate-meta.mjs --check  (exits 1 when it is out of date)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { format, resolveConfig } from "prettier";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const SOURCE = join(here, "../../db/types.ts");
const TARGET = join(here, "meta.generated.ts");

const file = ts.createSourceFile(
  SOURCE,
  readFileSync(SOURCE, "utf8"),
  ts.ScriptTarget.Latest,
  true,
);

const nameOf = (node) => (ts.isStringLiteral(node) ? node.text : node.getText(file));

function member(type, name) {
  if (!ts.isTypeLiteralNode(type)) throw new Error(`expected an object type around "${name}"`);
  const found = type.members.find((m) => m.name !== undefined && nameOf(m.name) === name);
  return found?.type;
}

const alias = file.statements.find(
  (s) => ts.isTypeAliasDeclaration(s) && s.name.text === "Database",
);
if (alias === undefined) throw new Error("types.ts has no Database type");
const publicType = member(alias.type, "public");

/** `string | null` → { kind, nullable }; an enum keeps its name so ordering follows its values. */
function describe(type) {
  const parts = ts.isUnionTypeNode(type) ? [...type.types] : [type];
  const isNull = (t) => ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword;
  const nullable = parts.some(isNull);
  const rest = parts.filter((t) => !isNull(t));
  if (rest.length !== 1) throw new Error(`unexpected union: ${type.getText(file)}`);
  const text = rest[0].getText(file).replace(/\s+/g, "");
  const enumMatch = /^Database\["public"\]\["Enums"\]\["(\w+)"\](\[\])?$/.exec(text);
  if (enumMatch) return { kind: enumMatch[2] ? "array" : "enum", nullable, enumName: enumMatch[1] };
  if (text === "string" || text === "number" || text === "boolean") return { kind: text, nullable };
  if (text === "Json") return { kind: "json", nullable };
  if (/^(string|number)\[\]$/.test(text)) return { kind: "array", nullable };
  if (text === "unknown") return { kind: "string", nullable: true };
  throw new Error(`unexpected column type: ${text}`);
}

const kindOf = (name, column) => {
  if (column.kind !== "string") return column.kind;
  if (/(_at|_until|_deadline)$/.test(name) || name === "at") return "timestamp";
  return /_due$/.test(name) ? "date" : "string";
};

const views = new Set(member(publicType, "Views").members.map((m) => nameOf(m.name)));
const tables = {};
const foreignKeys = [];
for (const group of ["Tables", "Views"]) {
  for (const entry of member(publicType, group).members) {
    if (!ts.isPropertySignature(entry)) continue;
    const table = nameOf(entry.name);
    const insert = member(entry.type, "Insert");
    const required = new Set(
      insert === undefined
        ? []
        : insert.members.filter((m) => m.questionToken === undefined).map((m) => nameOf(m.name)),
    );
    const columns = {};
    for (const column of member(entry.type, "Row").members) {
      const name = nameOf(column.name);
      const described = describe(column.type);
      columns[name] = {
        kind: kindOf(name, described),
        nullable: described.nullable,
        ...(described.enumName === undefined ? {} : { enumName: described.enumName }),
        ...(required.has(name) ? { required: true } : {}),
      };
    }
    tables[table] = { view: group === "Views", columns };
    for (const relation of member(entry.type, "Relationships")?.elements ?? []) {
      const list = (key) => member(relation, key).elements.map((e) => e.literal.text);
      const name = member(relation, "foreignKeyName").literal.text;
      const target = member(relation, "referencedRelation").literal.text;
      const from = list("columns");
      const to = list("referencedColumns");
      if (from.length !== 1) throw new Error(`composite foreign key ${name} is not supported`);
      // The generator lists a view of the target table (project_stats) under the same key: skip it.
      if (views.has(target)) continue;
      const single = member(relation, "isOneToOne").literal.kind === ts.SyntaxKind.TrueKeyword;
      foreignKeys.push({
        name,
        table,
        column: from[0],
        target,
        targetColumn: to[0],
        ...(single ? { oneToOne: true } : {}),
      });
    }
  }
}

const enums = {};
for (const entry of member(publicType, "Enums").members) {
  const parts = ts.isUnionTypeNode(entry.type) ? entry.type.types : [entry.type];
  enums[nameOf(entry.name)] = parts.map((t) => t.literal.text);
}
const functions = member(publicType, "Functions").members.map((m) => nameOf(m.name));

/** One line per column / key, so a schema change reads as a small diff. */
const lines = (record, indent) =>
  Object.entries(record)
    .map(([key, value]) => `${indent}${JSON.stringify(key)}: ${JSON.stringify(value)},`)
    .join("\n");
const tableText = Object.entries(tables)
  .map(
    ([name, { view, columns }]) =>
      `  ${JSON.stringify(name)}: {\n    view: ${view},\n    columns: {\n${lines(columns, "      ")}\n    },\n  },`,
  )
  .join("\n");

const source = `// Generated by generate-meta.mjs from src/lib/db/types.ts. Do not edit.
export type ColumnKind =
  | "string" | "number" | "boolean" | "json" | "array" | "enum" | "timestamp" | "date";
export type ColumnMeta = {
  readonly kind: ColumnKind;
  readonly nullable: boolean;
  readonly enumName?: string;
  /** No default: an insert must give it. */
  readonly required?: boolean;
};
export type TableMeta = {
  readonly view: boolean;
  readonly columns: Readonly<Record<string, ColumnMeta>>;
};
export type ForeignKey = {
  readonly name: string;
  readonly table: string;
  readonly column: string;
  readonly target: string;
  readonly targetColumn: string;
  /** The column is unique too, so the other side embeds one row or null, not a list. */
  readonly oneToOne?: boolean;
};

export const TABLES: Readonly<Record<string, TableMeta>> = {
${tableText}
};

export const FOREIGN_KEYS: readonly ForeignKey[] = [
${foreignKeys.map((fk) => `  ${JSON.stringify(fk)},`).join("\n")}
];

export const ENUMS: Readonly<Record<string, readonly string[]>> = {
${lines(enums, "  ")}
};

/** Every function in the public schema. */
export const FUNCTIONS: readonly string[] = [
${functions.map((name) => `  ${JSON.stringify(name)},`).join("\n")}
];
`;

// In the repository's own style, so the formatter and `--check` agree.
const output = await format(source, { ...(await resolveConfig(TARGET)), filepath: TARGET });

if (process.argv.includes("--check")) {
  const current = readFileSync(TARGET, "utf8");
  if (current !== output) {
    console.error("meta.generated.ts is out of date: node src/lib/demo/store/generate-meta.mjs");
    process.exit(1);
  }
} else {
  writeFileSync(TARGET, output);
  console.log(
    `${Object.keys(tables).length} tables and views, ${foreignKeys.length} foreign keys, ${functions.length} functions`,
  );
}
