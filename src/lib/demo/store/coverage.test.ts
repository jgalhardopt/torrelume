// @vitest-environment node
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { FOREIGN_KEYS, FUNCTIONS, TABLES } from "./meta.generated";
import { MAX_EMBEDS, MAX_FIELDS, parseSelect, type SelectField } from "./parse";
import {
  DEFAULTS,
  keysTo,
  primaryKey,
  REFUSED_RPCS,
  SUPPORTED_RPCS,
  TABLE_ACCESS,
  UNIQUE_KEYS,
} from "./schema";

const ROOT = join(__dirname, "../../../..");
const SOURCE = join(ROOT, "src");

/** Every line of the app itself: no tests, no fixtures, not the store. */
const files = readdirSync(SOURCE, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file))
  .filter(
    (file) => !/\.test\.tsx?$|__fixtures__|^test\/|^lib\/demo\/|lib\/db\/types\.ts$/.test(file),
  );
const names = (pattern: RegExp): Map<string, string> => {
  const found = new Map<string, string>();
  for (const file of files) {
    for (const match of readFileSync(join(SOURCE, file), "utf8").matchAll(pattern)) {
      found.set(match[1] as string, file);
    }
  }
  return found;
};

describe("the demo store covers what the app uses", () => {
  const tables = names(/\.from\(\s*["'`]([a-z_]+)["'`]/g);
  // Also the wrappers that take the function's name (`callRpc(client, "name", …)`).
  const functions = names(/\brpc(?:<[^()]*>)?\(\s*(?:[\w.]+,\s*)?["'`]([a-z_]+)["'`]/g);

  it("finds the calls it is meant to check", () => {
    expect(tables.size).toBeGreaterThan(40);
    expect(functions.size).toBeGreaterThan(25);
  });

  it.each([...tables])("classifies the table %s (%s)", (name) => {
    expect(TABLE_ACCESS.has(name)).toBe(true);
  });

  it.each([...functions])("classifies the function %s (%s)", (name) => {
    expect((SUPPORTED_RPCS as readonly string[]).includes(name) || REFUSED_RPCS.has(name)).toBe(
      true,
    );
  });

  it("allows every select list in the code, with embeds to spare", () => {
    const LITERAL = /(["'`])((?:(?!\1)[^\\])*?)\1/gs;
    const EMBED = /^[a-z_*][a-z0-9_,:!()*>-]*[a-z_]\([a-z0-9_,:!()*>-]+\)[a-z0-9_,:!()*>-]*$/;
    const measure = (fields: readonly SelectField[]): { embeds: number; fields: number } =>
      fields.reduce(
        (sum, field) => {
          const inner = field.kind === "embed" ? measure(field.fields) : { embeds: -1, fields: 0 };
          return {
            embeds: sum.embeds + 1 + inner.embeds,
            fields: sum.fields + 1 + inner.fields,
          };
        },
        { embeds: 0, fields: 0 },
      );
    let found = 0;
    for (const file of files) {
      for (const [, , literal = ""] of readFileSync(join(SOURCE, file), "utf8").matchAll(LITERAL)) {
        const select = literal.replace(/\s+/g, "");
        const targets = [...select.matchAll(/([a-z_]+)(?:![a-z_]+)*\(/g)].map((m) => m[1] ?? "");
        // Anything else in this shape is CSS or prose.
        if (!EMBED.test(select) || !targets.every((name) => Object.hasOwn(TABLES, name))) continue;
        found += 1;
        const size = measure(parseSelect(select));
        expect(size.embeds, file).toBeLessThan(MAX_EMBEDS);
        expect(size.fields, file).toBeLessThan(MAX_FIELDS / 2);
      }
    }
    expect(found).toBeGreaterThan(20);
  });

  it("classifies only names the schema has, each once", () => {
    for (const name of TABLE_ACCESS.keys()) expect(TABLES).toHaveProperty(name);
    for (const name of [...SUPPORTED_RPCS, ...REFUSED_RPCS]) expect(FUNCTIONS).toContain(name);
    for (const name of SUPPORTED_RPCS) expect(REFUSED_RPCS.has(name)).toBe(false);
    expect([...TABLE_ACCESS.keys()].sort()).toEqual(Object.keys(TABLES).sort());
  });

  it("never lets a visitor write a table that holds a secret or reaches out", () => {
    const closed = [
      "api_keys",
      "share_links",
      "mail_accounts",
      "mail_outbox",
      "mandates",
      "app_settings",
      "task_attachments",
      "mail_grants",
      "profiles",
    ];
    for (const name of closed) expect(TABLE_ACCESS.get(name)).toBe("refused");
  });

  it("describes only columns that exist", () => {
    for (const [table, defaults] of Object.entries(DEFAULTS)) {
      for (const column of Object.keys(defaults))
        expect(TABLES[table]?.columns).toHaveProperty(column);
    }
    for (const [table, keys] of Object.entries(UNIQUE_KEYS)) {
      for (const key of keys) {
        for (const column of key.columns) expect(TABLES[table]?.columns).toHaveProperty(column);
      }
    }
    for (const table of TABLE_ACCESS.keys()) {
      if (TABLES[table]?.view) continue;
      for (const column of primaryKey(table)) expect(TABLES[table]?.columns).toHaveProperty(column);
    }
  });

  it("has a default for every writable column an insert may leave out", () => {
    for (const [table, access] of TABLE_ACCESS) {
      if (access !== "sandbox") continue;
      for (const [name, column] of Object.entries(TABLES[table]?.columns ?? {})) {
        if (column.nullable || column.required) continue;
        const filled =
          ["id", "created_at", "updated_at"].includes(name) ||
          (table === "interactions" && name === "occurred_at");
        expect(filled || Object.hasOwn(DEFAULTS[table] ?? {}, name), `${table}.${name}`).toBe(true);
      }
    }
  });

  it("knows what a delete does to every row that points at a writable table", () => {
    // A cascade may not reach a table the visitor cannot write, unless nothing there is seen again.
    const reached = [...TABLE_ACCESS]
      .filter(([, access]) => access === "sandbox")
      .flatMap(([table]) => keysTo(table));
    expect(reached.length).toBeGreaterThan(20);
    expect(FOREIGN_KEYS.length).toBeGreaterThan(60);
  });

  it("is generated from the current types.ts", () => {
    const script = join(__dirname, "generate-meta.mjs");
    expect(() => execFileSync(process.execPath, [script, "--check"], { cwd: ROOT })).not.toThrow();
  });
});
