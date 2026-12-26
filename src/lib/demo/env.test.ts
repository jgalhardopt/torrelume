// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import names from "./env-names.json";
import { applyDemoEnvironment, assertDemoEnvironment, demoEnvironmentProblems } from "./env";
import { DEMO_SUPABASE_URL } from "./flag";

const ROOT = join(__dirname, "../../..");
const known = new Set([...names.allowed, ...names.refused, ...Object.keys(names.fixed)]);

describe("the demo's environment", () => {
  it("starts with nothing set, and with its own placeholders", () => {
    expect(demoEnvironmentProblems({})).toEqual([]);
    const env: Record<string, string | undefined> = { PORT: "4010" };
    applyDemoEnvironment(env);
    expect(env).toMatchObject({
      NEXT_PUBLIC_SUPABASE_URL: DEMO_SUPABASE_URL,
      NEXT_PUBLIC_SITE_URL: "http://localhost:4010",
    });
    expect(() => assertDemoEnvironment(env)).not.toThrow();
  });

  it.each<[string, Record<string, string>]>([
    ["a real Supabase project", { NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co" }],
    ["a service key", { SUPABASE_SERVICE_ROLE_KEY: "sb_secret_something" }],
    ["an internal Supabase address", { SUPABASE_INTERNAL_URL: "http://kong:8000" }],
    ...names.refused.map(
      (name) => [name, { [name]: "something" }] as [string, Record<string, string>],
    ),
  ])("does not start next to %s, and never repeats the value", (_what, env) => {
    const [name, value] = Object.entries(env)[0] as [string, string];
    let message = "";
    try {
      assertDemoEnvironment(env);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(name);
    expect(message).not.toContain(value);
  });

  it("takes an empty variable as not set", () => {
    expect(
      demoEnvironmentProblems(Object.fromEntries(names.refused.map((name) => [name, " "]))),
    ).toEqual([]);
  });

  it("classifies every variable the app reads", () => {
    const missing = new Set<string>();
    for (const file of readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(file) || /\.test\.|__fixtures__|^test\//.test(file)) continue;
      const text = readFileSync(join(ROOT, "src", file), "utf8");
      for (const [, name] of text.matchAll(/\benv\.([A-Z][A-Z0-9_]{2,})\b/g)) {
        if (!known.has(name as string) && name !== "NEXT_RUNTIME") missing.add(`${name} (${file})`);
      }
    }
    for (const [, name] of readFileSync(join(ROOT, ".env.example"), "utf8").matchAll(
      /^#?\s?([A-Z][A-Z0-9_]+)=/gm,
    )) {
      if (!known.has(name as string)) missing.add(`${name} (.env.example)`);
    }
    // A new one is `allowed` (harmless), `fixed` (a placeholder) or `refused` (secret, address).
    expect([...missing]).toEqual([]);
  });
});
