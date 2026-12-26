/**
 * `CRON_SECRET`, as every scheduled route reads it (docs/dev/cron-routes.md).
 *
 * The one secret opens all of them, and on a public install anyone can call them, so a value that can
 * be guessed counts as no value: the routes then refuse every call (500), whatever header it carries.
 * The comparison itself is constant-time and lives in `requireWebhookSecret`.
 */
import { log } from "@/lib/log";

export const CRON_SECRET_MIN_LENGTH = 16;

let warned = false;

export function cronSecret(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const value = env.CRON_SECRET?.trim();
  if (!value) return undefined;
  if (value.length >= CRON_SECRET_MIN_LENGTH) return value;
  if (!warned) {
    warned = true;
    log("error", "cron.not_configured", {
      message: `CRON_SECRET is shorter than ${CRON_SECRET_MIN_LENGTH} characters: every scheduled route refuses. Use: openssl rand -hex 32`,
    });
  }
  return undefined;
}
