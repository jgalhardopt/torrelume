/**
 * `POST /api/cron/atlas-calls` (docs/02 §11.4 "Sweep", ADR-0029 D4 + D6), every minute
 * from `torrelume-atlas-calls.timer` on the server with `X-Cron-Secret` (as §9.4). One run:
 *
 * 1. open calls past `call_ends_at + 5 min` end as `swept`: `seconds = max_seconds`, the upper-bound
 *    cost (`cost_estimated`), their ledger row; then the after-call work (prompts denied, results
 *    and the summary to Telegram) and one Telegram line saying the call was closed;
 * 2. ended calls still without usage after 5 minutes ("Parar tudo", a lost `end`) are billed at the
 *    upper bound and get their ledger row;
 * 3. hand-offs "Parar tudo" stopped are stopped upstream once (`stop_sent_at`);
 * 4. hand-offs left `running` past `started_at + ATLAS_CHAT_TIMEOUT_MS + 60 s` become `lost`;
 * 5. finished hand-offs of ended calls not heard in the call go to Telegram («Depois da chamada»);
 * 6. ended calls with no summary sent yet (the detached `end` work died) get it.
 *
 * Answers counts only: `{calls_swept, handoffs_lost, telegram_sent}`. One run at a time per process.
 */
import { tr } from "@/i18n/voice";
import { requireWebhookSecret } from "@/lib/auth/api-keys";
import { ApiError, toApiError } from "@/lib/auth/errors";

import { deliverAfterHangup, scheduleDeliveryDrop, stopKilledHandoffs } from "./handoffs";
import { upperBoundEur } from "./prices";
import { afterCall, sendSummary, type CallDeps } from "./service";

export const SWEEP_GRACE_MS = 5 * 60_000;
const HANDOFF_EXTRA_MS = 60_000;
/** The detached `end` work gets this long before the sweep repeats it. */
const AFTER_END_MS = 2 * 60_000;
const SUMMARY_HORIZON_MS = 24 * 60 * 60_000;

export interface SweepCounts {
  readonly calls_swept: number;
  readonly handoffs_lost: number;
  readonly telegram_sent: number;
}

export async function runSweep(deps: CallDeps): Promise<SweepCounts> {
  let telegram = 0;
  const notify = async (text: string) => {
    const ok = await deps.notify(text);
    if (ok) telegram += 1;
    return ok;
  };
  const d: CallDeps = { ...deps, notify, detach: false };
  const now = deps.now();
  const t = now.getTime();
  const hd = {
    store: d.store,
    hermes: d.hermes,
    notify,
    now: d.now,
    log: (e: string, f: Record<string, unknown>) => d.log("info", e, f),
  };

  // 1. calls with no end
  let swept = 0;
  for (const call of await d.store.listCalls({ open: true, limit: 50 })) {
    const endsAt = Date.parse(call.started_at) + call.max_seconds * 1000;
    if (endsAt + SWEEP_GRACE_MS > t) continue;
    const ended = await d.store.updateCall(
      call.id,
      {
        ended_at: now.toISOString(),
        end_reason: "swept",
        seconds: call.max_seconds,
        cost_eur: upperBoundEur(call.max_seconds),
        cost_estimated: true,
      },
      { open: true },
    );
    if (ended === null) continue;
    swept += 1;
    const ledger = await d.store.recordUsage(call.id).catch(() => null);
    if (ledger?.ok !== true) d.log("warn", "voice.sweep.usage_not_recorded", { call_id: call.id });
    scheduleDeliveryDrop(call.id, t);
    await notify(
      tr(
        "Call with Atlas closed by the system: the app never got the end. I counted the maximum ({value} min, €{value2}).",
        {
          value: Math.round(call.max_seconds / 60),
          value2: upperBoundEur(call.max_seconds).toFixed(2),
        },
      ),
    );
    await afterCall(d, call.id);
  }

  // 2. ended without usage
  for (const call of await d.store.listCalls({
    open: false,
    costNull: true,
    endedBefore: new Date(t - SWEEP_GRACE_MS).toISOString(),
    limit: 50,
  })) {
    const billed = await d.store.updateCall(
      call.id,
      { cost_eur: upperBoundEur(call.max_seconds), cost_estimated: true },
      { costNull: true },
    );
    if (billed === null) continue;
    const ledger = await d.store.recordUsage(call.id).catch(() => null);
    if (ledger?.ok !== true) d.log("warn", "voice.sweep.usage_not_recorded", { call_id: call.id });
  }

  // 3. "Parar tudo" stops upstream
  await stopKilledHandoffs(hd);

  // 4. lost hand-offs
  let lost = 0;
  const lostBefore = new Date(t - d.hermes.timeoutMs - HANDOFF_EXTRA_MS).toISOString();
  for (const row of await d.store.listHandoffs({
    status: "running",
    startedBefore: lostBefore,
    limit: 100,
  })) {
    const marked = await d.store.updateHandoff(
      row.id,
      { status: "lost", finished_at: now.toISOString() },
      { status: "running" },
    );
    if (marked !== null) {
      lost += 1;
      // A lost mail run's throwaway session is removed too (nothing will read it again).
      if (row.kind === "ler_correio" && row.hermes_session_id !== null) {
        await d.hermes.deleteSession(row.hermes_session_id).catch(() => undefined);
      }
    }
  }

  // 5. results not heard in the call
  for (const row of await d.store.listHandoffs({ undelivered: true, limit: 100 })) {
    const call = await d.store.getCall(row.call_id);
    if (call === null || call.ended_at === null) continue;
    if (Date.parse(call.ended_at) + AFTER_END_MS > t) continue;
    await deliverAfterHangup(hd, row);
  }

  // 6. summaries the detached end work did not send
  for (const call of await d.store.listCalls({
    open: false,
    summaryUnsent: true,
    endedBefore: new Date(t - AFTER_END_MS).toISOString(),
    endedAfter: new Date(t - SUMMARY_HORIZON_MS).toISOString(),
    limit: 20,
  })) {
    await sendSummary(d, call.id);
  }

  return { calls_swept: swept, handoffs_lost: lost, telegram_sent: telegram };
}

const lock = { running: false };

export interface SweepOutcome {
  readonly status: number;
  readonly body: unknown;
  readonly log: Record<string, unknown>;
}

export async function handleSweepCron(
  input: { readonly cronSecret: string | undefined; readonly deps: () => CallDeps },
  request: Request,
): Promise<SweepOutcome> {
  try {
    if (!input.cronSecret) throw ApiError.internal("CRON_SECRET is not configured");
    requireWebhookSecret(request.headers.get("X-Cron-Secret"), input.cronSecret);
  } catch (error) {
    const apiError = toApiError(error);
    return { status: apiError.status, body: apiError.toEnvelope(), log: { error: apiError.code } };
  }
  if (lock.running) {
    return {
      status: 200,
      body: { calls_swept: 0, handoffs_lost: 0, telegram_sent: 0, busy: true },
      log: { busy: true },
    };
  }
  lock.running = true;
  try {
    const counts = await runSweep(input.deps());
    return { status: 200, body: counts, log: { ...counts } };
  } catch {
    const apiError = ApiError.internal("atlas calls sweep failed");
    return { status: 500, body: apiError.toEnvelope(), log: { error: "run_failed" } };
  } finally {
    lock.running = false;
  }
}
