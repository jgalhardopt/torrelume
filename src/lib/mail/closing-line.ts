import "server-only";

/**
 * ADR-0026 D6, A3 — the one Telegram line the owner gets when one of Atlas's mail windows
 * ends: "✉️ O Atlas leu 12 cabeçalhos e 3 mensagens (Gmail, 09:12–09:42)." Counts, his own account
 * names and the times only (`closingLine`, `atlas-access.ts`).
 *
 * A window ends in three ways, and only one of them is an event in the app: the owner presses "Fechar"
 * (the action calls `sendClosingLines` right after), "Parar tudo" / a revoked key closes it inside a
 * database trigger, and expiry is computed (`expires_at <= now()`), never written. So a timer calls
 * `POST /api/cron/mail-windows` every minute (`torrelume-mail-windows.timer` on the server), which calls
 * `mail_grant_closing_claim` (migration 115, service_role): each ended window is marked once and
 * returned with its counts. Sent from Atlas's bot (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_CHAT_ID`),
 * like the Correio outbox's lines.
 *
 * **At most once (A3).** The claim marks before the line goes; a Telegram failure loses that line
 * (logged as a count) and the window stays on Sentinela with its counts. Without a bot token or a
 * chat id nothing is claimed at all, so configuring them later still tells the owner about windows that
 * ended in the last 24 hours. Logs carry counts only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { requireWebhookSecret } from "@/lib/auth/api-keys";
import { ApiError, toApiError } from "@/lib/auth/errors";
import type { ErrorEnvelope } from "@/lib/contracts/common";
import type { Database } from "@/lib/db/types";
import { log } from "@/lib/log";
import { sendTelegramMessage, type FetchLike } from "@/lib/telegram/client";

import { closingLine } from "./atlas-access";

export interface ClosingDeps {
  readonly db: SupabaseClient<Database>;
  readonly telegram: {
    readonly botToken: string | undefined;
    readonly chatId: string | undefined;
    readonly fetch?: FetchLike;
  };
}

export interface ClosingCounts {
  /** Windows marked as told this run. */
  readonly claimed: number;
  readonly sent: number;
  /** Marked without a line: a schedule window, or one that ended over 24 h ago. */
  readonly skipped: number;
  /** The line did not go (Telegram refused or timed out): lost, at most once. */
  readonly failed: number;
  /** No bot token or chat id: nothing was claimed. */
  readonly notConfigured?: boolean;
}

/** One window per run is plenty in practice; 20 keeps a backlog (Telegram down) to one batch. */
export const CLOSING_BATCH = 20;

const claimedSchema = z.array(
  z.object({
    grant_id: z.string(),
    opened_at: z.string(),
    ended_at: z.string(),
    ended_how: z.string(),
    headers_listed: z.number().int().nonnegative(),
    bodies_read: z.number().int().nonnegative(),
    drafts_saved: z.number().int().nonnegative(),
    account_labels: z.array(z.string()),
    accounts: z.number().int().nonnegative(),
    send: z.boolean(),
  }),
);

const ZERO: ClosingCounts = { claimed: 0, sent: 0, skipped: 0, failed: 0 };

export async function sendClosingLines(
  deps: ClosingDeps,
  limit: number = CLOSING_BATCH,
): Promise<ClosingCounts> {
  if (!deps.telegram.botToken || !deps.telegram.chatId) return { ...ZERO, notConfigured: true };

  const { data, error } = await deps.db.rpc("mail_grant_closing_claim", { p_limit: limit });
  if (error !== null) throw new Error("mail_grant_closing_claim failed");
  const parsed = claimedSchema.safeParse(data);
  // The rows are marked already; an answer this code cannot read loses their lines, loudly.
  if (!parsed.success) {
    log("error", "mail.closing_unreadable", { error: "unexpected_answer" });
    return ZERO;
  }

  let sent = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of parsed.data) {
    if (!row.send) {
      skipped += 1;
      continue;
    }
    const text = closingLine({
      accountLabels: row.account_labels,
      accounts: row.accounts,
      openedAt: row.opened_at,
      endedAt: row.ended_at,
      endedHow: row.ended_how,
      headersListed: row.headers_listed,
      bodiesRead: row.bodies_read,
      draftsSaved: row.drafts_saved,
    });
    const result = await sendTelegramMessage(
      { chatId: deps.telegram.chatId, text },
      {
        botToken: deps.telegram.botToken,
        ...(deps.telegram.fetch === undefined ? {} : { fetch: deps.telegram.fetch }),
      },
    );
    if (result.ok) sent += 1;
    else failed += 1;
  }
  if (failed > 0) log("warn", "mail.closing_telegram_failed", { failed });
  return { claimed: parsed.data.length, sent, skipped, failed };
}

// ── Cron route ───────────────────────────────────────────────────────────────────────────────

export interface ClosingRunLock {
  running: boolean;
}
const processLock: ClosingRunLock = { running: false };

export interface ClosingCronOutcome {
  readonly status: number;
  readonly body: ClosingCounts | ErrorEnvelope;
  readonly log: {
    route: "cron.mail-windows";
    status: number;
    error: string | null;
    busy?: boolean;
  } & Partial<ClosingCounts>;
}

/**
 * `POST /api/cron/mail-windows`: `X-Cron-Secret`, then one run at a time (torrelume is one Node
 * process). `deps` is built after the secret check. Answers counts only.
 */
export async function handleMailWindowsCron(
  input: { cronSecret: string | undefined; deps: () => ClosingDeps; lock?: ClosingRunLock },
  request: Request,
): Promise<ClosingCronOutcome> {
  try {
    if (!input.cronSecret) throw ApiError.internal("CRON_SECRET is not configured");
    requireWebhookSecret(request.headers.get("X-Cron-Secret"), input.cronSecret);
  } catch (error) {
    const apiError = toApiError(error);
    return {
      status: apiError.status,
      body: apiError.toEnvelope(),
      log: { route: "cron.mail-windows", status: apiError.status, error: apiError.code },
    };
  }
  const lock = input.lock ?? processLock;
  if (lock.running) {
    return {
      status: 200,
      body: ZERO,
      log: { route: "cron.mail-windows", status: 200, error: null, busy: true, ...ZERO },
    };
  }
  lock.running = true;
  try {
    const counts = await sendClosingLines(input.deps());
    return {
      status: 200,
      body: counts,
      log: { route: "cron.mail-windows", status: 200, error: null, ...counts },
    };
  } catch {
    const apiError = ApiError.internal("mail windows run failed");
    return {
      status: 500,
      body: apiError.toEnvelope(),
      log: { route: "cron.mail-windows", status: 500, error: "run_failed" },
    };
  } finally {
    lock.running = false;
  }
}
