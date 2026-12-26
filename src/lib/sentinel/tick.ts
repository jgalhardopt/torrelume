/**
 * One sentinel tick (every minute in the worker): read a snapshot, run the rules, record
 * what is new (pausing where a rule asks), push the pending critical events if D5 allows, and beat.
 *
 * No silent fail-open:
 *   - every snapshot part is read on its own; a failed part and a rule that throws each become an
 *     event of their own (`sentinel.part_failed`, `sentinel.rule_error`), so a blind spot is visible
 *     in the briefing, not just in a log;
 *   - hard-cap pauses are re-applied on every tick while the cap holds (only the event is deduped);
 *   - a tick with any error is "bad": the heartbeat says `ok: false` (the health check and the agent host
 *     watcher read it), and after `degradedAfterBadTicks` bad ticks in a row the sentinel sends
 *     "sentinel degraded" straight through its channels, outside the event pipeline and the daily cap.
 */
import { tr } from "@/i18n/sentinel";
import { planAlert } from "./alerts";
import { deliverAlert, type AlertChannels, type ChannelDeps } from "./channels";
import type { SentinelConfig } from "./config";
import { describeError } from "./redact";
import { capsAreSoft, evaluate } from "./rules";
import type { SentinelStore } from "./store";
import { utcHourKey } from "./time";
import type { Finding, Snapshot } from "./types";

const DEFAULT_LOGS_COMMAND = "docker logs --tail 50 torrelume-sentinel";

export interface TickDeps {
  readonly store: SentinelStore;
  readonly config: SentinelConfig;
  readonly channels: AlertChannels;
  readonly channelDeps?: ChannelDeps;
  /** The app's URL for links in alerts (https://app.example.com); null = no link. */
  readonly siteUrl: string | null;
  /** What the "degraded" alert tells the owner to run (`SENTINEL_LOGS_HINT`). */
  readonly logsCommand?: string | null;
  readonly now: () => Date;
  /**
   * When this sentinel process started (the worker sets it once).
   * The liveness rule's start-up grace counts from it; absent = no grace.
   */
  readonly startedAt?: Date;
  readonly log: (event: string, fields: Record<string, unknown>) => void;
}

/** Kept by the worker between ticks (bad-tick count seeded from the last heartbeat at start). */
export interface TickState {
  lastHardeningAt: number | null;
  badTicks?: number;
  lastDegradedAlertAt?: number | null;
}

export interface TickResult {
  readonly ok: boolean;
  readonly findings: number;
  readonly recorded: number;
  readonly duplicates: number;
  readonly paused: readonly string[];
  readonly repaused: readonly string[];
  readonly alert: string;
  readonly notified: number;
  readonly badTicks: number;
  readonly degradedAlert: "sent" | "failed" | null;
  readonly errors: readonly string[];
}

/** An internal-failure finding: never pauses, deduped per subject per hour. */
function selfFinding(rule: string, subject: string, error: string, now: Date): Finding {
  return {
    rule,
    severity: "alert",
    mandateId: null,
    agentId: null,
    summary:
      rule === "sentinel.part_failed"
        ? tr('Sentinel: reading "{subject}" failed; the rules that depend on it are blind.', {
            subject,
          })
        : tr('Sentinel: the "{subject}" rule failed.', { subject }),
    detail: { subject, error },
    dedupe: `${rule}:${subject}:${utcHourKey(now)}`,
    pause: null,
  };
}

export async function sentinelTick(deps: TickDeps, state: TickState): Promise<TickResult> {
  const started = deps.now();
  const errors: string[] = [];
  const paused: string[] = [];
  const repaused: string[] = [];
  let findings = 0;
  let recorded = 0;
  let duplicates = 0;
  let snapshot: Snapshot | null = null;

  const intervalMs = deps.config.hardening.intervalMinutes * 60_000;
  const withHardening =
    state.lastHardeningAt === null || started.getTime() - state.lastHardeningAt >= intervalMs;

  // 1. snapshot → rules → record --------------------------------------------------------------
  try {
    snapshot = await deps.store.loadSnapshot(deps.config, withHardening);
    const hardeningFailed = snapshot.partErrors?.some((p) => p.part === "hardening") ?? false;
    if (withHardening && !hardeningFailed) state.lastHardeningAt = started.getTime();
  } catch (error) {
    errors.push(`snapshot: ${describeError(error, 120)}`);
  }

  if (snapshot) {
    const evaluated = evaluate(snapshot, deps.config, { startedAt: deps.startedAt ?? null });
    const all: Finding[] = [...evaluated.findings];
    for (const failed of snapshot.partErrors ?? []) {
      errors.push(`part ${failed.part}: ${failed.error}`);
      all.push(selfFinding("sentinel.part_failed", failed.part, failed.error, snapshot.now));
    }
    for (const failed of evaluated.errors) {
      errors.push(`rule ${failed}`);
      const name = failed.split(":")[0] ?? "rule";
      all.push(selfFinding("sentinel.rule_error", name, failed.slice(0, 200), snapshot.now));
    }
    findings = all.length;

    let known = new Set<string>();
    try {
      known = await deps.store.knownDedupe(all.map((f) => f.dedupe));
    } catch (error) {
      errors.push(`dedupe: ${describeError(error, 120)}`);
    }
    for (const finding of all) {
      if (known.has(finding.dedupe)) {
        duplicates += 1;
        // Hard caps: the event exists, the pause is applied again (a resumed mandate still over).
        if (finding.repeatPause && finding.pause) {
          try {
            const again = await deps.store.pauseOnly(
              finding.pause.mandateIds,
              finding.pause.reason,
            );
            if (again.length > 0) {
              repaused.push(...again);
              deps.log("sentinel.repaused", { rule: finding.rule, mandate_ids: again });
            }
          } catch (error) {
            errors.push(`repause ${finding.rule}: ${describeError(error, 120)}`);
          }
        }
        continue;
      }
      try {
        const outcome = await deps.store.record(finding);
        if (outcome.eventId === null) {
          duplicates += 1;
          continue;
        }
        recorded += 1;
        paused.push(...outcome.paused);
        deps.log("sentinel.finding", {
          rule: finding.rule,
          severity: finding.severity,
          event_id: outcome.eventId,
          mandate_id: finding.mandateId,
          paused: outcome.paused,
        });
      } catch (error) {
        errors.push(`record ${finding.rule}: ${describeError(error, 120)}`);
      }
    }
  }

  // 2. immediate alerts (D5) --------------------------------------------------------------------
  let alert = "none";
  let notified = 0;
  try {
    const pending = await deps.store.pendingCritical(deps.config.alerts.maxAgeHours);
    const sentToday = pending.length > 0 ? await deps.store.messagesSentToday(deps.now()) : 0;
    const decision = planAlert(
      pending,
      { now: deps.now(), sentToday, siteUrl: deps.siteUrl },
      deps.config,
    );
    if (!decision.send) {
      alert = decision.reason;
    } else {
      const delivery = await deliverAlert(
        { subject: decision.plan.subject, text: decision.plan.text },
        deps.channels,
        deps.channelDeps,
      );
      if (delivery.ok) {
        notified = await deps.store.markNotified(decision.plan.events.map((e) => e.id));
        alert = `sent:${delivery.channel}`;
      } else {
        alert = "delivery_failed";
        errors.push(...delivery.errors.map((e) => `alert: ${e}`));
      }
      deps.log("sentinel.alert", {
        result: alert,
        events: decision.plan.events.length,
        notified,
      });
    }
  } catch (error) {
    errors.push(`alerts: ${describeError(error, 120)}`);
  }

  // 3. degraded: N bad ticks in a row → straight to the owner --------------------------------------------
  const bad = errors.length > 0;
  const badTicks = bad ? (state.badTicks ?? 0) + 1 : 0;
  state.badTicks = badTicks;
  let degradedAlert: TickResult["degradedAlert"] = null;
  const a = deps.config.alerts;
  const lastSent = state.lastDegradedAlertAt ?? null;
  if (
    badTicks >= a.degradedAfterBadTicks &&
    (lastSent === null || started.getTime() - lastSent >= a.degradedRepeatMinutes * 60_000)
  ) {
    const text = [
      tr("[CRITICAL] {app} Sentinel degraded"),
      tr("{badTicks} checks in a row with errors; normal alerts may not be going out.", {
        badTicks,
      }),
      ...errors.slice(0, 3).map((e) => `- ${e}`),
      deps.logsCommand ?? DEFAULT_LOGS_COMMAND,
    ].join("\n");
    const delivery = await deliverAlert(
      { subject: tr("[{app} Sentinel] degraded"), text },
      deps.channels,
      deps.channelDeps,
    );
    degradedAlert = delivery.ok ? "sent" : "failed";
    if (delivery.ok) state.lastDegradedAlertAt = started.getTime();
    deps.log("sentinel.degraded", { bad_ticks: badTicks, delivered: delivery.ok });
  } else if (!bad) {
    state.lastDegradedAlertAt = null;
  }

  // 4. heartbeat ---------------------------------------------------------------------------------
  const result: TickResult = {
    ok: !bad,
    findings,
    recorded,
    duplicates,
    paused,
    repaused,
    alert,
    notified,
    badTicks,
    degradedAlert,
    errors: errors.slice(0, 10),
  };
  try {
    await deps.store.heartbeat(heartbeatDetail(result, deps, snapshot, started, withHardening));
  } catch (error) {
    deps.log("sentinel.heartbeat_failed", { error: describeError(error, 120) });
  }
  if (!result.ok) deps.log("sentinel.tick_errors", { errors: result.errors });
  return result;
}

/** What the sentinel's heartbeat carries: its health, and the caps it enforces (for the briefing). */
function heartbeatDetail(
  result: TickResult,
  deps: TickDeps,
  snapshot: Snapshot | null,
  started: Date,
  withHardening: boolean,
): Record<string, unknown> {
  const c = deps.config;
  const softUntil =
    snapshot?.firstApiUseAt != null
      ? new Date(Date.parse(snapshot.firstApiUseAt) + c.caps.softDays * 86_400_000).toISOString()
      : null;
  return {
    ok: result.ok,
    // The process start the liveness grace counts from (null = no grace).
    started_at: deps.startedAt?.toISOString() ?? null,
    bad_ticks: result.badTicks,
    tick_ms: Math.max(0, deps.now().getTime() - started.getTime()),
    findings: result.findings,
    recorded: result.recorded,
    paused: result.paused.length,
    repaused: result.repaused.length,
    alert: result.alert,
    notified: result.notified,
    degraded_alert: result.degradedAlert,
    hardening_checked: withHardening,
    errors: result.errors,
    channels: {
      telegram: deps.channels.telegram !== null,
      email: deps.channels.email !== null,
    },
    caps: {
      month_total_eur: c.caps.monthTotalEur,
      month_by_provider_eur: c.caps.monthByProviderEur,
      mode: snapshot ? (capsAreSoft(snapshot, c) ? "soft" : "hard") : null,
      soft_until: softUntil,
    },
    subscription_limits: {
      five_hour_pct: c.subscription.fiveHourPct,
      seven_day_pct: c.subscription.sevenDayPct,
    },
  };
}
