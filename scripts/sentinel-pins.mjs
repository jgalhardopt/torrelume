#!/usr/bin/env node
/**
 * Recomputes the function hashes pinned in `AUDIT_FN_SHA256` (src/lib/sentinel/config.ts) from the
 * migrations.
 *
 * Why: the sentinel compares the body of audit_log's two trigger functions in the running database
 * with these hashes and reports a difference as tampering. The hash covers every character between the
 * dollar quotes, comments included, so any edit or renaming inside those bodies changes it.
 *
 * When to run it: after a migration redefines one of the functions, and after any mechanical rewrite of
 * supabase/migrations. Run it in the rewritten tree, after
 * the rewrite and before the tests:
 *
 *   node scripts/sentinel-pins.mjs            rewrite the constants in place
 *   node scripts/sentinel-pins.mjs --check    exit 1 when they do not match, write nothing
 *   node scripts/sentinel-pins.mjs --root DIR work on another checkout (default: this one)
 *
 * A database must be built from the same migrations as the app that watches it: never carry hashes from
 * one tree to another. `src/lib/sentinel/hardening.test.ts` runs the same check.
 *
 * It reads the function names from the constant itself, takes the last definition across the migrations
 * in file order, and stops with an error when it cannot find one: a pin is never dropped or guessed.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CONFIG = join("src", "lib", "sentinel", "config.ts");
const MIGRATIONS = join("supabase", "migrations");
const BLOCK = /(export const AUDIT_FN_SHA256[^=]*=\s*\{)([\s\S]*?)(\n\};)/;
const PIN = /("public\.([a-z_][a-z0-9_]*)\(\)":\s*")([0-9a-f]{64})(")/g;

/** The body (`pg_proc.prosrc`) of the last definition of `public.<name>()`, or null. */
export function lastFunctionBody(root, name) {
  const definition = new RegExp(
    `create (?:or replace )?function public\\.${name}\\(\\)[\\s\\S]*?\\bas (\\$[A-Za-z_]*\\$)([\\s\\S]*?)\\1;`,
    "g",
  );
  let body = null;
  const files = readdirSync(join(root, MIGRATIONS))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const sql = readFileSync(join(root, MIGRATIONS, file), "utf8");
    for (const match of sql.matchAll(definition)) body = match[2];
  }
  return body;
}

/** config.ts with every pin recomputed. Throws when the constant or a function is not found. */
export function repin(root) {
  const source = readFileSync(join(root, CONFIG), "utf8");
  const block = BLOCK.exec(source);
  if (block === null) throw new Error(`${CONFIG}: AUDIT_FN_SHA256 not found`);
  const pins = {};
  const inner = block[2].replace(PIN, (_, before, name, _old, after) => {
    const body = lastFunctionBody(root, name);
    if (body === null) throw new Error(`${MIGRATIONS}: no definition of public.${name}()`);
    const sha = createHash("sha256").update(body, "utf8").digest("hex");
    pins[`public.${name}()`] = sha;
    return `${before}${sha}${after}`;
  });
  if (Object.keys(pins).length === 0) throw new Error(`${CONFIG}: AUDIT_FN_SHA256 has no pins`);
  const updated = source.replace(BLOCK, () => `${block[1]}${inner}${block[3]}`);
  return { source, updated, pins };
}

function main(args) {
  const at = args.indexOf("--root");
  const root = resolve(
    at === -1 ? join(dirname(fileURLToPath(import.meta.url)), "..") : (args[at + 1] ?? ""),
  );
  const { source, updated, pins } = repin(root);
  for (const [name, sha] of Object.entries(pins)) console.log(`${sha}  ${name}`);
  if (updated === source) {
    console.log(`${CONFIG}: up to date`);
    return 0;
  }
  if (args.includes("--check")) {
    console.error(`${CONFIG}: the pins do not match the migrations; run scripts/sentinel-pins.mjs`);
    return 1;
  }
  writeFileSync(join(root, CONFIG), updated);
  console.log(`${CONFIG}: rewritten`);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
