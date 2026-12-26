/**
 * @vitest-environment node
 *
 * The hardening-drift rule compares `audit_log_refuse_change()`'s body hash with a
 * committed value. This keeps that value equal to the migration that defines the function, so a
 * change to the function (a later migration) fails here first instead of raising a false alert on
 * a running install.
 */
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { repin } from "../../../scripts/sentinel-pins.mjs";
import { AUDIT_ACL_EXPECTED, AUDIT_FN_SHA256 } from "./config";

const ROOT = process.cwd();

const hardeningScript = (): string =>
  readFileSync(join(ROOT, "supabase", "hardening", "harden-supabase-admin.sql"), "utf8");

describe("hardening: the sentinel's expected values come from the committed sources", () => {
  it("pins the body of each audit_log function as the migrations define it", () => {
    // Fails after a change to one of the functions: run `node scripts/sentinel-pins.mjs`.
    const { pins } = repin(ROOT);
    expect(Object.keys(pins).sort()).toEqual([
      "public.audit_log_guard_insert()",
      "public.audit_log_refuse_change()",
    ]);
    expect(pins).toEqual(AUDIT_FN_SHA256);
  });

  it("audit_log's expected ACL is check_hardening()'s v_want in the hardening script", () => {
    const script = hardeningScript();
    const match = /v_want\s+text\[\]\s*:=\s*array\[([^\]]*)\]/.exec(script);
    expect(match).not.toBeNull();
    const want = [...(match?.[1] ?? "").matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
    expect(want).toEqual([...AUDIT_ACL_EXPECTED].sort());
  });
});

describe("scripts/sentinel-pins.mjs on a rewritten tree", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A copy of the two inputs with a value renamed in the SQL. */
  function rewritten(): string {
    const dir = mkdtempSync(join(tmpdir(), "sentinel-pins-"));
    dirs.push(dir);
    mkdirSync(join(dir, "src", "lib", "sentinel"), { recursive: true });
    cpSync(join(ROOT, "src/lib/sentinel/config.ts"), join(dir, "src/lib/sentinel/config.ts"));
    cpSync(join(ROOT, "supabase/migrations"), join(dir, "supabase/migrations"), {
      recursive: true,
    });
    for (const file of readdirSync(join(dir, "supabase/migrations"))) {
      const path = join(dir, "supabase/migrations", file);
      writeFileSync(
        path,
        readFileSync(path, "utf8").replaceAll("audit_log is append-only", "renamed"),
      );
    }
    return dir;
  }

  it("gives new hashes for the renamed bodies and changes nothing else in config.ts", () => {
    const dir = rewritten();
    const { source, updated, pins } = repin(dir);
    expect(pins).not.toEqual(AUDIT_FN_SHA256);
    const withoutHashes = (text: string) => text.replace(/[0-9a-f]{64}/g, "");
    expect(withoutHashes(updated)).toBe(withoutHashes(source));
    writeFileSync(join(dir, "src/lib/sentinel/config.ts"), updated);
    expect(repin(dir).updated).toBe(updated);
  });

  it("stops when a pinned function has no definition", () => {
    const dir = rewritten();
    rmSync(join(dir, "supabase/migrations"), { recursive: true });
    mkdirSync(join(dir, "supabase/migrations"));
    expect(() => repin(dir)).toThrow(/no definition of public\.audit_log_/);
  });
});
