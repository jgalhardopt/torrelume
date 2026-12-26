#!/usr/bin/env node
/**
 * Lighthouse performance budget (docs/00-TECH-SHEET.md §7: "Lighthouse performance
 * ≥ 85 on `/` with 30 projects / 300 tasks seeded").
 *
 * Runs Lighthouse programmatically (via `lighthouse` + `chrome-launcher`, both pinned exact
 * devDependencies — see package.json) against a *running, already-authenticated* app: this
 * script does not log in and does not seed data. Load `supabase/seed-perf.sql` first
 * (scripts/perf/README.md) and point $PERF_URL at a URL that resolves straight to the canvas
 * (e.g. a browser session already holding the admin cookie, or a future unauthenticated perf
 * route). The script does not
 * fake a login flow Lighthouse itself cannot drive.
 *
 * Usage: PERF_URL=http://localhost:3311/ node scripts/perf/lighthouse.mjs
 * Exit code: 0 when the performance category score ≥ PERF_BUDGET (default 85), 1 otherwise.
 */
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as chromeLauncher from "chrome-launcher";
import lighthouse from "lighthouse";

const PERF_URL = process.env.PERF_URL ?? "http://localhost:3311/";
const PERF_BUDGET = Number(process.env.PERF_BUDGET ?? 85);

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const EVIDENCE_DIR = path.join(ROOT, "docs", "evidence");

function today() {
  return new Date().toISOString().slice(0, 10);
}

async function main() {
  console.log(`[perf] launching Chrome for Lighthouse against ${PERF_URL}`);
  const chrome = await chromeLauncher.launch({
    chromeFlags: ["--headless=new", "--no-sandbox", "--disable-gpu"],
  });

  let runnerResult;
  try {
    runnerResult = await lighthouse(
      PERF_URL,
      { port: chrome.port, output: "json", onlyCategories: ["performance"] },
      undefined,
    );
  } finally {
    await chrome.kill();
  }

  if (runnerResult === undefined) {
    console.error("[perf] Lighthouse produced no result — is the target URL reachable?");
    process.exit(1);
  }

  const { lhr } = runnerResult;
  const score = Math.round((lhr.categories.performance?.score ?? 0) * 100);

  await mkdir(EVIDENCE_DIR, { recursive: true });
  const reportPath = path.join(EVIDENCE_DIR, `lighthouse-${today()}.json`);
  await writeFile(reportPath, runnerResult.report, "utf8");
  console.log(`[perf] report written to ${path.relative(ROOT, reportPath)}`);

  console.log(`[perf] performance score: ${score} (budget: ${PERF_BUDGET})`);
  if (score < PERF_BUDGET) {
    console.error(
      `[perf] FAIL — performance ${score} is below the docs/00 §7 budget of ${PERF_BUDGET}`,
    );
    process.exit(1);
  }

  console.log("[perf] PASS");
}

main().catch((error) => {
  console.error("[perf] Lighthouse run failed:", error);
  process.exit(1);
});
