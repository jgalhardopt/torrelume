/** @vitest-environment node */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { BOT_ROUTE, botPause, createRunner, JOBS, nextRun } from "../../../scripts/cron.mjs";

const MINUTE = 60_000;
const NOON = Date.UTC(2026, 0, 5, 12, 0, 30);

describe("the jobs", () => {
  it("are the table in docs/dev/cron-routes.md, with its intervals and timeouts", () => {
    const table = readFileSync(join(process.cwd(), "docs/dev/cron-routes.md"), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("| `/api/"))
      .map((line) => line.split("|").map((cell) => cell.trim()));
    const documented = Object.fromEntries(
      table.map((cells) => [cells[1]?.replaceAll("`", ""), `${cells[4]}, ${cells[5]}`]),
    );
    const every = (job: (typeof JOBS)[number]) =>
      job.every === undefined ? "once a day" : `${job.every} minute${job.every === 1 ? "" : "s"}`;
    expect({
      ...Object.fromEntries(JOBS.map((job) => [job.route, `${every(job)}, ${job.timeout} s`])),
      [BOT_ROUTE]: "in a loop, 80 s",
    }).toEqual(documented);
  });

  it("call routes that exist", () => {
    for (const { route } of [...JOBS, { route: BOT_ROUTE }]) {
      expect(existsSync(join(process.cwd(), "src/app", route, "route.ts")), route).toBe(true);
    }
  });
});

describe("nextRun", () => {
  it("stays on the minute grid", () => {
    expect(nextRun({ every: 1 }, NOON)).toBe(Date.UTC(2026, 0, 5, 12, 1));
    expect(nextRun({ every: 5 }, NOON)).toBe(Date.UTC(2026, 0, 5, 12, 5));
    expect(nextRun({ every: 5 }, Date.UTC(2026, 0, 5, 12, 5))).toBe(Date.UTC(2026, 0, 5, 12, 10));
  });

  it("runs a daily job once a day, at its time in UTC", () => {
    const daily = { dailyAt: 210 };
    expect(nextRun(daily, NOON)).toBe(Date.UTC(2026, 0, 6, 3, 30));
    expect(nextRun(daily, Date.UTC(2026, 0, 6, 3, 29))).toBe(Date.UTC(2026, 0, 6, 3, 30));
    expect(nextRun(daily, Date.UTC(2026, 0, 6, 3, 30))).toBe(Date.UTC(2026, 0, 7, 3, 30));
  });
});

describe("botPause", () => {
  it("follows the table of the bot loop", () => {
    const ok = (body: unknown) => botPause({ ok: true, body });
    expect([
      ok({}),
      ok({ busy: true }),
      ok({ notConfigured: true }),
      ok({ telegramFailed: true }),
    ]).toEqual([0, 2_000, MINUTE, 10_000]);
    expect(botPause({ ok: false, body: null })).toBe(10_000);
  });
});

describe("the runner", () => {
  function setup(answers: (() => Response | Promise<Response>)[]) {
    let clock = NOON;
    const lines: string[] = [];
    const calls: { url: string; at: number; secret: string | null }[] = [];
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, at: clock, secret: new Headers(init.headers).get("x-cron-secret") });
      const answer = answers.shift();
      if (answer === undefined) throw new Error("no more answers");
      return answer();
    });
    const runner = createRunner({
      appUrl: "http://app:3000",
      secret: "s".repeat(16),
      fetcher: fetcher as unknown as typeof fetch,
      now: () => clock,
      sleep: async (ms: number) => {
        clock += Math.max(0, ms);
      },
      log: (line: string) => lines.push(line),
    });
    const running = () => answers.length > 0;
    return { runner, running, calls, lines, spend: (ms: number) => (clock += ms) };
  }
  const json =
    (body: unknown, status = 200) =>
    () =>
      new Response(JSON.stringify(body), { status });

  it("sends the secret, prints a route's state when it changes, and every failure", async () => {
    const { runner, running, calls, lines } = setup([
      json({ due: 0 }),
      json({ due: 0 }),
      json({ error: "no" }, 500),
      json({ error: "no" }, 500),
      json({ due: 1 }),
    ]);
    await runner.runJob({ route: "/api/cron/x", every: 1, timeout: 5 }, running);
    expect(calls.map((call) => [call.url, call.secret])[0]).toEqual([
      "http://app:3000/api/cron/x",
      "s".repeat(16),
    ]);
    expect(lines.map((line) => line.split(" ").slice(2).join(" "))).toEqual([
      "ok",
      'failed 500 {"error":"no"}',
      'failed 500 {"error":"no"}',
      "ok",
    ]);
  });

  it("does not start a run while the one before it is still going", async () => {
    const { runner, running, calls, spend } = setup([
      () => {
        spend(3 * MINUTE + 1);
        return new Response("{}");
      },
      json({}),
    ]);
    await runner.runJob({ route: "/api/cron/x", every: 1, timeout: 240 }, running);
    expect(((calls[1]?.at ?? 0) - (calls[0]?.at ?? 0)) / MINUTE).toBe(4);
  });

  it("asks less often while an integration is not set up", async () => {
    const { runner, running, calls } = setup([
      json({ gateway: "not_configured" }),
      json({}),
      json({}),
    ]);
    await runner.runJob({ route: "/api/cron/x", every: 1, timeout: 5 }, running);
    const minutes = calls.map((call) => Math.round((call.at - (calls[0]?.at ?? 0)) / MINUTE));
    expect(minutes).toEqual([0, 11, 12]);
  });

  it("survives an app that does not answer", async () => {
    const { runner, running, lines } = setup([
      () =>
        Promise.reject(
          Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }),
        ),
      json({}),
    ]);
    await runner.runJob({ route: "/api/cron/x", every: 1, timeout: 5 }, running);
    expect(lines[0]).toContain("failed 0 ECONNREFUSED");
    expect(lines[1]).toMatch(/ok$/);
  });
});
