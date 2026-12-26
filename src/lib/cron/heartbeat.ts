import "server-only";

/**
 * Is anything calling the cron routes? The app has no scheduler (docs/dev/cron-routes.md), so a
 * promise that a job keeps ("sent tomorrow at 09:00") is empty on an install where nobody set one up.
 * The routes behind such promises leave their time here on every authenticated call, and the screens
 * ask how old it is before they accept.
 *
 * A failed write never stops the job, and an unreadable table counts as "running": a warning needs
 * evidence, not a database hiccup.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/db/types";
import { log } from "@/lib/log";

import { cronSecret } from "./secret";

type Db = SupabaseClient<Database>;

/** The jobs somebody relies on through the interface; both run every minute. */
export type RunnerJob = "mail-outbox" | "calendar-remind";

/** Ten missed runs: longer than a restart or an update, shorter than a promise made in vain. */
export const RUNNER_STALE_MS = 10 * 60_000;

export type RunnerState =
  | { readonly running: true }
  | {
      readonly running: false;
      /** `no_secret`: the routes refuse every call. `never`: no call yet. `stopped`: none lately. */
      readonly reason: "no_secret" | "never" | "stopped";
      readonly lastRunAt: string | null;
    };

/** Notes an authenticated call of `job`. Best effort. */
export async function recordBeat(db: Db, job: RunnerJob, now: Date): Promise<void> {
  try {
    const { error } = await db
      .from("cron_heartbeats")
      .upsert({ job, last_run_at: now.toISOString() }, { onConflict: "job" });
    if (error !== null) log("warn", "cron.heartbeat_failed", { job, error: "db" });
  } catch {
    log("warn", "cron.heartbeat_failed", { job, error: "db" });
  }
}

export async function runnerState(db: Db, job: RunnerJob, now: Date): Promise<RunnerState> {
  if (cronSecret() === undefined) return { running: false, reason: "no_secret", lastRunAt: null };
  try {
    const { data, error } = await db
      .from("cron_heartbeats")
      .select("last_run_at")
      .eq("job", job)
      .maybeSingle();
    if (error !== null) return { running: true };
    if (!data) return { running: false, reason: "never", lastRunAt: null };
    return now.getTime() - Date.parse(data.last_run_at) <= RUNNER_STALE_MS
      ? { running: true }
      : { running: false, reason: "stopped", lastRunAt: data.last_run_at };
  } catch {
    return { running: true };
  }
}
