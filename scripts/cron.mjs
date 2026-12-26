#!/usr/bin/env node
/**
 * npm run cron — the app's scheduler: calls the timed routes of docs/dev/cron-routes.md.
 *
 * The Docker stack runs it as a service of its own; elsewhere, keep it running next to the app (systemd,
 * pm2, a second terminal). One process is enough, and two do no harm: the routes can overlap.
 *
 *   CRON_SECRET   the same value as the app's; from the settings file when the environment has none
 *   APP_URL       where the app answers, default http://127.0.0.1:3000
 *
 * It prints failures, the first good answer of each route, and nothing else.
 */
import { readSettings } from "./admin-code.mjs";
import { asCommand, SetupError } from "./setup.mjs";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

/** `every` in minutes, or `dailyAt` in minutes after midnight UTC. `timeout` is the caller's patience. */
export const JOBS = [
  { route: "/api/cron/calendar-remind", every: 1, timeout: 40 },
  { route: "/api/cron/mail-outbox", every: 1, timeout: 50 },
  { route: "/api/cron/mail-windows", every: 1, timeout: 50 },
  { route: "/api/cron/atlas-calls", every: 1, timeout: 50 },
  { route: "/api/cron/gateway-reconcile", every: 1, timeout: 40 },
  { route: "/api/cron/mail-rules", every: 5, timeout: 240 },
  { route: "/api/cron/mail-digest", every: 5, timeout: 170 },
  { route: "/api/cron/archive", dailyAt: 3 * 60 + 30, timeout: 150 },
];
export const BOT_ROUTE = "/api/internal/torrelume-bot/poll";
const BOT_TIMEOUT = 80;

/** An integration that is not set up is asked again after this, not every minute. */
const NOT_CONFIGURED_PAUSE = 10 * MINUTE;

const notConfigured = (body) => body?.notConfigured === true || body?.gateway === "not_configured";

/** The next start of a job after `now`: on the minute grid, so a restart does not shift it. */
export function nextRun(job, now) {
  if (job.dailyAt !== undefined) {
    const today = Math.floor(now / DAY) * DAY + job.dailyAt * MINUTE;
    return today > now ? today : today + DAY;
  }
  const step = job.every * MINUTE;
  return (Math.floor(now / step) + 1) * step;
}

/** How long to wait before the bot's next poll (docs/dev/cron-routes.md, "The bot loop"). */
export function botPause(answer) {
  if (!answer.ok || answer.body?.telegramFailed === true) return 10 * SECOND;
  if (notConfigured(answer.body)) return MINUTE;
  if (answer.body?.busy === true) return 2 * SECOND;
  return 0;
}

export function createRunner({
  appUrl,
  secret,
  fetcher = fetch,
  now = () => Date.now(),
  sleep,
  log = (line) => console.log(line),
}) {
  /** The last state of each route, so that only changes are printed. */
  const states = new Map();

  async function call(route, timeout) {
    let answer;
    try {
      const response = await fetcher(`${appUrl}${route}`, {
        method: "POST",
        headers: { "x-cron-secret": secret },
        redirect: "error",
        signal: AbortSignal.timeout(timeout * SECOND),
      });
      const text = await response.text();
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
      answer = { ok: response.status === 200, status: response.status, body, text };
    } catch (error) {
      answer = { ok: false, status: 0, body: null, text: error.cause?.code ?? error.name };
    }
    const state = answer.ok ? (notConfigured(answer.body) ? "not configured" : "ok") : "failed";
    if (state === "failed" || states.get(route) !== state) {
      const detail = state === "failed" ? ` ${answer.status} ${answer.text.slice(0, 200)}` : "";
      log(`${new Date(now()).toISOString()} ${route} ${state}${detail}`);
    }
    states.set(route, state);
    return answer;
  }

  /** One job, for ever: a run never starts before the one before it has ended. */
  async function runJob(job, running = () => true) {
    while (running()) {
      await sleep(nextRun(job, now()) - now());
      if (!running()) return;
      const answer = await call(job.route, job.timeout);
      if (answer.ok && notConfigured(answer.body)) await sleep(NOT_CONFIGURED_PAUSE);
    }
  }

  async function runBot(running = () => true) {
    while (running()) {
      const pause = botPause(await call(BOT_ROUTE, BOT_TIMEOUT));
      if (pause > 0) await sleep(pause);
    }
  }

  return { call, runJob, runBot };
}

async function main() {
  const secret = (process.env.CRON_SECRET || readSettings().CRON_SECRET || "").trim();
  if (secret.length < 16) {
    throw new SetupError(
      "CRON_SECRET is missing or shorter than 16 characters. Run: npm run setup",
    );
  }
  const appUrl = (process.env.APP_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => process.exit(0));

  const runner = createRunner({
    appUrl,
    secret,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),
  });
  console.log(`cron: ${JOBS.length} jobs and the bot loop for ${appUrl}`);
  await Promise.all([...JOBS.map((job) => runner.runJob(job)), runner.runBot()]);
}

asCommand(import.meta.url, main);
