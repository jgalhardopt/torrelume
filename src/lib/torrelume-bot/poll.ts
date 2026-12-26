import "server-only";

/**
 * ADR-0026 D10, A6 — the poll: torrelume's bot asks Telegram for taps, outbound only.
 *
 * No webhook: the app may only be reachable on a private network, and Telegram can only call a
 * public address. So the poller on the server (`torrelume-bot-poller`, a systemd service) calls `POST
 * /api/internal/torrelume-bot/poll` in a loop, and each call is one `getUpdates` long poll (≤ 25 s)
 * made by the app itself, with the token from the app's own environment. The poller holds no token
 * and no logic.
 *
 * **Offset.** The next `getUpdates` offset lives in the database (`torrelume_bot_state`), not in the
 * poller or the container, so a restarted poller or a recreated app never replays a tap. It moves
 * to `update_id + 1` only once that update was handled (a refusal is handled); when the database
 * could not be asked, the run stops there and the same update comes back next time. Whatever
 * Telegram returns is handled and the offset follows it, even downwards: Telegram picks a new,
 * random first `update_id` after a week without updates (this bot's normal idle), and an offset
 * that refused lower ids would skip that tap for ever. For the same reason an offset older than a
 * day is not sent at all (Telegram then answers from its earliest unconfirmed update; it keeps
 * updates for 24 hours, and every update handled before was confirmed by the poll that followed).
 * A replay would be harmless anyway: a nonce is single-use.
 *
 * One poll at a time (`lock`): two concurrent `getUpdates` calls on one bot make Telegram answer
 * 409 to one of them. Logs and answers carry counts only.
 */
import { requireWebhookSecret } from "@/lib/auth/api-keys";
import { ApiError, toApiError } from "@/lib/auth/errors";
import type { ErrorEnvelope } from "@/lib/contracts/common";
import { log } from "@/lib/log";

import { getUpdates, type TelegramUpdate } from "./api";
import { handleCallbackQuery, handleMessage, settleMailMessages, type BotRuntime } from "./mail";

export interface PollCounts {
  /** Updates Telegram returned. */
  readonly updates: number;
  /** Updates handled (the offset moved past them). */
  readonly handled: number;
  readonly taps: number;
  /** Taps that decided a request (allowed or refused). */
  readonly decided: number;
  /** Taps refused before the database: not the owner, or not one of torrelume's buttons. */
  readonly forbidden: number;
  /** Messages edited to their outcome this run. */
  readonly settled: number;
  /** The run stopped at an update the database could not take; it comes back next time. */
  readonly stalled: boolean;
  readonly telegramFailed: boolean;
}

const EMPTY: PollCounts = {
  updates: 0,
  handled: 0,
  taps: 0,
  decided: 0,
  forbidden: 0,
  settled: 0,
  stalled: false,
  telegramFailed: false,
};

/** An offset last moved longer ago than this is not sent (see above). */
export const OFFSET_STALE_MS = 24 * 60 * 60 * 1000;

/** The offset to send: the stored one, or 0 (Telegram's earliest unconfirmed) when stale. */
export async function readOffset(rt: BotRuntime): Promise<number> {
  const { data, error } = await rt.db
    .from("torrelume_bot_state")
    .select("update_offset, updated_at")
    .eq("id", 1)
    .maybeSingle();
  if (error !== null) throw new Error("torrelume_bot_state read failed");
  if (data === null) return 0;
  const age = (rt.now ?? (() => new Date()))().getTime() - Date.parse(data.updated_at);
  return age > OFFSET_STALE_MS ? 0 : data.update_offset;
}

/**
 * Stores the next offset (the handled update + 1). One poll at a time per process (the lock), so
 * there is no other writer to race.
 */
export async function storeOffset(rt: BotRuntime, next: number): Promise<void> {
  const { error } = await rt.db
    .from("torrelume_bot_state")
    .update({ update_offset: next, updated_at: (rt.now ?? (() => new Date()))().toISOString() })
    .eq("id", 1);
  if (error !== null) throw new Error("torrelume_bot_state write failed");
}

/** One long poll, the updates it returned, then the sweep of messages whose request ended. */
export async function pollOnce(
  rt: BotRuntime,
  options: { timeoutSeconds?: number } = {},
): Promise<PollCounts> {
  const offset = await readOffset(rt);
  const batch = await getUpdates(
    rt.fetch === undefined
      ? { token: rt.config.token }
      : { token: rt.config.token, fetch: rt.fetch },
    options.timeoutSeconds === undefined
      ? { offset }
      : { offset, timeoutSeconds: options.timeoutSeconds },
  );

  let counts: PollCounts = { ...EMPTY };
  if (!batch.ok) {
    counts = { ...counts, telegramFailed: true };
  } else {
    const updates = [...(batch.result ?? [])].sort((a, b) => a.update_id - b.update_id);
    counts = { ...counts, updates: updates.length };
    for (const update of updates) {
      try {
        counts = tally(counts, await handleUpdate(rt, update));
        await storeOffset(rt, update.update_id + 1);
        counts = { ...counts, handled: counts.handled + 1 };
      } catch {
        counts = { ...counts, stalled: true };
        break;
      }
    }
  }

  try {
    const settled = await settleMailMessages(rt);
    counts = { ...counts, settled: settled.settled };
  } catch {
    log("warn", "torrelume_bot.settle_failed", { error: "settle" });
  }
  return counts;
}

type UpdateResult = "decided" | "tap" | "forbidden" | "other";

async function handleUpdate(rt: BotRuntime, update: TelegramUpdate): Promise<UpdateResult> {
  if (update.callback_query !== undefined) {
    const outcome = await handleCallbackQuery(rt, update.callback_query);
    if (outcome === "allowed" || outcome === "refused") return "decided";
    if (outcome === "forbidden" || outcome === "invalid") return "forbidden";
    return "tap";
  }
  if (update.message !== undefined) await handleMessage(rt, update.message);
  return "other";
}

function tally(counts: PollCounts, result: UpdateResult): PollCounts {
  switch (result) {
    case "decided":
      return { ...counts, taps: counts.taps + 1, decided: counts.decided + 1 };
    case "forbidden":
      return { ...counts, taps: counts.taps + 1, forbidden: counts.forbidden + 1 };
    case "tap":
      return { ...counts, taps: counts.taps + 1 };
    case "other":
      return counts;
  }
}

// ── Route ───────────────────────────────────────────────────────────────────────────────────

export interface PollLock {
  running: boolean;
}
const processLock: PollLock = { running: false };

export type PollBody =
  (PollCounts & { readonly busy?: boolean }) | { readonly notConfigured: true };

export interface PollOutcome {
  readonly status: number;
  readonly body: PollBody | ErrorEnvelope;
  readonly log: {
    route: "internal.torrelume-bot.poll";
    status: number;
    error: string | null;
  } & Partial<PollCounts & { busy: boolean; notConfigured: boolean }>;
}

const ROUTE = "internal.torrelume-bot.poll" as const;

/**
 * `POST /api/internal/torrelume-bot/poll`: `X-Cron-Secret` (`CRON_SECRET`, as the cron routes), then
 * one poll at a time. Without the bot's token or the owner's chat id it answers `{notConfigured: true}`
 * at once and the poller waits a minute before asking again.
 */
export async function handleTorrelumeBotPoll(
  input: {
    cronSecret: string | undefined;
    runtime: () => BotRuntime | null;
    lock?: PollLock;
    timeoutSeconds?: number;
  },
  request: Request,
): Promise<PollOutcome> {
  try {
    if (!input.cronSecret) throw ApiError.internal("CRON_SECRET is not configured");
    requireWebhookSecret(request.headers.get("X-Cron-Secret"), input.cronSecret);
  } catch (error) {
    const apiError = toApiError(error);
    return {
      status: apiError.status,
      body: apiError.toEnvelope(),
      log: { route: ROUTE, status: apiError.status, error: apiError.code },
    };
  }

  const rt = input.runtime();
  if (rt === null) {
    return {
      status: 200,
      body: { notConfigured: true },
      log: { route: ROUTE, status: 200, error: null, notConfigured: true },
    };
  }

  const lock = input.lock ?? processLock;
  if (lock.running) {
    return {
      status: 200,
      body: { ...EMPTY, busy: true },
      log: { route: ROUTE, status: 200, error: null, busy: true },
    };
  }
  lock.running = true;
  try {
    const counts = await pollOnce(
      rt,
      input.timeoutSeconds === undefined ? {} : { timeoutSeconds: input.timeoutSeconds },
    );
    return {
      status: 200,
      body: counts,
      log: { route: ROUTE, status: 200, error: null, ...counts },
    };
  } catch {
    const apiError = ApiError.internal("torrelume bot poll failed");
    return {
      status: 500,
      body: apiError.toEnvelope(),
      log: { route: ROUTE, status: 500, error: "poll_failed" },
    };
  } finally {
    lock.running = false;
  }
}
