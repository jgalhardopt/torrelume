/**
 * The environment a demo may run in. The demo is public and its data is invented; a real Supabase
 * URL, a service key or an integration's secret next to it means somebody pointed the wrong image
 * at the wrong place, so it does not start.
 *
 * `env-names.json` classifies every variable the app reads (`env.test.ts` fails on a new one), and
 * `scripts/demo.mjs` blanks the refused ones for its child processes, because Next loads
 * `.env.local` by itself.
 *
 * Imported by `next.config.ts`: no path alias, nothing from Next.
 */
import names from "./env-names.json";

type Environment = Record<string, string | undefined>;

export const DEMO_ENV: Readonly<Record<string, string>> = names.fixed;

/** What is wrong with the environment, by variable name. Never a value. */
export function demoEnvironmentProblems(env: Environment): string[] {
  const given = (name: string): string => env[name]?.trim() ?? "";
  return [
    ...names.refused.filter((name) => given(name) !== ""),
    ...Object.entries(names.fixed)
      .filter(([name, value]) => given(name) !== "" && given(name) !== value)
      .map(([name]) => name),
  ];
}

export const demoEnvironmentRefusal = (problems: readonly string[]): string =>
  `This is the demo build: it holds invented data only and will not start next to real settings. Unset ${problems.join(", ")}.`;

export function assertDemoEnvironment(env: Environment): void {
  const problems = demoEnvironmentProblems(env);
  if (problems.length > 0) throw new Error(demoEnvironmentRefusal(problems));
}

/** Fills in the placeholders the app needs to find. */
export function applyDemoEnvironment(env: Environment): void {
  for (const [name, value] of Object.entries(DEMO_ENV)) env[name] = value;
  // The demo's own name for the app's setting: how many proxies are in front.
  if (env.DEMO_PROXY_HOPS) env.TRUSTED_PROXY_HOPS = env.DEMO_PROXY_HOPS;
  env.OWNER_NAME ||= "Robin";
  env.NEXT_PUBLIC_SITE_URL ||= `http://localhost:${env.PORT || "3000"}`;
}
