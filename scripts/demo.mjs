/**
 * Runs the whole app with invented data and no outside service: `npm run demo`.
 *
 *   npm run demo                 build once, then serve on http://localhost:4010
 *   npm run demo -- --port 4100  another port
 *   npm run demo -- --build      build only        --start   serve the last build only
 *
 * The demo is its own kind of build (`src/lib/demo/flag.ts`), kept in `.next-demo` so it never
 * replaces a real one. It never takes a setting from `.env.local`: Next is told that the files are
 * already read, and every variable that could reach a real service is set to an empty string as well
 * (one that is set wins over a file).
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const names = JSON.parse(readFileSync(join(root, "src/lib/demo/env-names.json"), "utf8"));
const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};
const port = Number(option("port") ?? process.env.DEMO_PORT ?? 4010);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("Give a port between 1 and 65535, for example: npm run demo -- --port 4100");
  process.exit(1);
}

const env = {
  ...process.env,
  ...Object.fromEntries(names.refused.map((name) => [name, ""])),
  ...names.fixed,
  NEXT_PUBLIC_DEMO_MODE: "1",
  NEXT_PUBLIC_BUILD_ID: "",
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_DIST_DIR: ".next-demo",
  NODE_ENV: "production",
  PORT: String(port),
  __NEXT_PROCESSED_ENV: "true",
};
// The build must not carry an address, not even an empty one: Next would write it into the code,
// and the server could no longer read its own when it starts.
delete env.NEXT_PUBLIC_SITE_URL;
const siteUrl = process.env.DEMO_SITE_URL ?? `http://localhost:${port}`;

const next = createRequire(join(root, "package.json")).resolve("next/dist/bin/next");
function run(command, extra) {
  const child = spawn(process.execPath, [next, ...command], {
    cwd: root,
    env: { ...env, ...extra },
    stdio: "inherit",
  });
  const stop = (signal) => child.kill(signal);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolve(code ?? (signal === null ? 1 : 0));
    });
  });
}

const portIsFree = () =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, () => probe.close(() => resolve(true)));
  });

const buildOnly = args.includes("--build");
const startOnly = args.includes("--start");
if (!buildOnly && !(await portIsFree())) {
  console.error(`Port ${port} is in use. Choose another: npm run demo -- --port ${port + 1}`);
  process.exit(1);
}
if (!startOnly) {
  const code = await run(["build", "--webpack"]);
  if (code !== 0) process.exit(code);
} else if (!existsSync(join(root, ".next-demo/BUILD_ID"))) {
  console.error("There is no demo build yet: npm run demo -- --build");
  process.exit(1);
}
if (!buildOnly) {
  console.log(`\nThe demo is at ${siteUrl}\n`);
  // This machine only; `--host 0.0.0.0` opens it to the network.
  const host = option("host") ?? "127.0.0.1";
  process.exit(
    await run(["start", "--port", String(port), "--hostname", host], {
      NEXT_PUBLIC_SITE_URL: siteUrl,
    }),
  );
}
