/**
 * The sentinel's rules (ADR-0021 D4), as pure functions: a `Snapshot` and the config in,
 * `Finding`s out. No IO, no clock but `snapshot.now`, so every rule is tested by firing it and by
 * not firing it (`rules.test.ts`).
 *
 * Severity follows D5. `critical` is pushed at once (≤ 6 messages a day, grouped): a hard budget
 * stop, a security finding, repeated out-of-mandate attempts, a service down. `alert` is shown first
 * in the 08:30 briefing; `digest` is listed there. A rule may ask for a pause; it can never ask for
 * anything else (the database gives the sentinel no other lever), and never for `mac_sessions`.
 *
 * Every finding carries a dedupe key (rule + subject + window). The database refuses a second event
 * with the same key, so a condition that lasts is reported once per window, not once per minute.
 *
 * Which clock: the € **budget** windows — a mandate's day and month, the
 * monthly caps — are **UTC** days and months, the gateway's own (Bifrost's calendar-aligned budgets
 * reset at 00:00 UTC), so the sentinel and the gateway agree about which day a call counts for. The
 * spend rules' dedupe keys are UTC dates for that reason. Everything that is not a budget stays on
 * the owner's day (`APP_TIMEZONE`): the out-of-mandate daily count, the once-a-day dedupe of the other
 * findings, the 6-messages-a-day alert cap (alerts.ts / pg-store.ts) and the 08:30 briefing.
 */
import { langTag } from "@/i18n/config";
import { tr } from "@/i18n/sentinel";
import { exemptRoles, type SentinelConfig, type SpendThresholds } from "./config";
import { redactSecrets } from "./redact";
import { ageMs, localDayKey, utcBucketKey, utcHourKey } from "./time";
import type { Finding, Heartbeat, MandateSnap, PauseIntent, RuleContext, Snapshot } from "./types";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const EUR = new Intl.NumberFormat(langTag(), { style: "currency", currency: "EUR" });
/** Sub-cent amounts (a cheap call, a test budget of €0.002) keep 4 decimals, never "0,00 €". */
const EUR_SMALL = new Intl.NumberFormat(langTag(), {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});
export const formatEur = (value: number): string =>
  value > 0 && value < 0.01 ? EUR_SMALL.format(value) : EUR.format(value);
export const formatPct = (value: number): string => tr("{value}%", { value: Math.round(value) });
const spentOf = (spent: number, budget: number): string =>
  tr("{spent} of {budget}", { spent: formatEur(spent), budget: formatEur(budget) });

/** `YYYY-MM-DD` of `now` in UTC: the budget day (the gateway's). */
export const utcDayKey = (now: Date): string => now.toISOString().slice(0, 10);
/** `YYYY-MM` of `now` in UTC: the budget month (the gateway's). */
export const utcMonthKey = (now: Date): string => now.toISOString().slice(0, 7);

/** No start time known: no start-up grace. */
export const NO_RULE_CONTEXT: RuleContext = { startedAt: null };

/** `builder 1a2b3c4d`: enough for the owner to find it on the Sentinela page, no secret in it. */
export function mandateLabel(mandate: Pick<MandateSnap, "id" | "role">): string {
  return `${mandate.role ?? tr("mandate")} ${mandate.id.slice(0, 8)}`;
}

const reason = (text: string): string => redactSecrets(text).slice(0, 500);

function pauseOf(
  mandates: readonly MandateSnap[],
  config: SentinelConfig,
  text: string,
  action: PauseIntent["action"] = "paused_mandate",
): PauseIntent | null {
  const exempt = exemptRoles(config);
  const ids = mandates
    .filter((m) => m.status === "active" && !(m.role !== null && exempt.has(m.role)))
    .map((m) => m.id);
  return ids.length === 0 ? null : { mandateIds: ids, reason: reason(text), action };
}

function isExempt(mandate: MandateSnap, config: SentinelConfig): boolean {
  return mandate.role !== null && exemptRoles(config).has(mandate.role);
}

/** The highest threshold `pct` reached, or null below the digest line. */
function level(pct: number, t: SpendThresholds): "digest" | "alert" | "pause" | null {
  if (pct >= t.pausePct) return "pause";
  if (pct >= t.alertPct) return "alert";
  if (pct >= t.digestPct) return "digest";
  return null;
}

function pctOf(spent: number, budget: number): number {
  if (budget > 0) return (spent / budget) * 100;
  return spent > 0 ? Number.POSITIVE_INFINITY : 0;
}

const thresholdOf = (lvl: "digest" | "alert" | "pause", t: SpendThresholds): number =>
  lvl === "pause" ? t.pausePct : lvl === "alert" ? t.alertPct : t.digestPct;

/* -------------------------------------------------------------------------- */
/* 1. API spend per mandate: 50 % digest, 80 % alert, 100 % pause             */
/* -------------------------------------------------------------------------- */

export function spendRule(snapshot: Snapshot, config: SentinelConfig): Finding[] {
  const spendBy = new Map(snapshot.spend.map((row) => [row.mandateId, row]));
  const out: Finding[] = [];
  const t = config.spend;

  for (const mandate of snapshot.mandates) {
    if (mandate.meter !== "api" || mandate.status !== "active") continue;
    const spent = spendBy.get(mandate.id);
    if (!spent) continue;

    const grains = [
      // Budget windows: UTC day and month, like the gateway's own budgets (and snapshot.spend).
      {
        grain: "day" as const,
        budget: mandate.eurPerDay,
        spent: spent.dayEur,
        key: utcDayKey(snapshot.now),
        word: tr("daily"),
      },
      {
        grain: "month" as const,
        budget: mandate.eurPerMonth,
        spent: spent.monthEur,
        key: utcMonthKey(snapshot.now),
        word: tr("monthly"),
      },
    ];
    for (const g of grains) {
      if (g.budget === null) continue;
      const pct = pctOf(g.spent, g.budget);
      const lvl = level(pct, t);
      if (!lvl) continue;
      const threshold = thresholdOf(lvl, t);
      const rule = `spend.mandate.${g.grain}_${threshold}`;
      const amounts = spentOf(g.spent, g.budget);
      const pause =
        lvl === "pause"
          ? pauseOf(
              [mandate],
              config,
              tr("{rule}: {amounts} ({word} budget)", { rule, amounts, word: g.word }),
            )
          : null;
      out.push({
        rule,
        severity: lvl === "pause" ? "critical" : lvl,
        mandateId: mandate.id,
        agentId: mandate.agentId,
        summary:
          lvl === "pause"
            ? tr("Mandate {mandate} reached {value} of the {word} budget ({amounts}): paused.", {
                mandate: mandateLabel(mandate),
                value: formatPct(Math.min(pct, 999)),
                word: g.word,
                amounts,
              })
            : tr("Mandate {mandate} is at {pct} of the {word} budget ({amounts}).", {
                mandate: mandateLabel(mandate),
                pct: formatPct(pct),
                word: g.word,
                amounts,
              }),
        detail: { grain: g.grain, spent_eur: g.spent, budget_eur: g.budget, pct: round2(pct) },
        dedupe: `${rule}:${mandate.id}:${g.key}`,
        pause,
        // A hard stop: re-paused on every tick while over the budget (only the event is deduped).
        repeatPause: lvl === "pause",
      });
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* 2. Overall API caps (total and per provider), soft for the first 14 days   */
/* -------------------------------------------------------------------------- */

/** Soft = warnings only: before any € was spent, and for `softDays` after the first one. */
export function capsAreSoft(snapshot: Snapshot, config: SentinelConfig): boolean {
  if (snapshot.firstApiUseAt === null) return true;
  return ageMs(snapshot.now, snapshot.firstApiUseAt) < config.caps.softDays * DAY;
}

export function capRule(snapshot: Snapshot, config: SentinelConfig): Finding[] {
  const out: Finding[] = [];
  const t = config.caps.thresholds;
  const soft = capsAreSoft(snapshot, config);
  // A budget: the UTC month (snapshot.totalMonthEur / providerSpend are summed from its start).
  const month = utcMonthKey(snapshot.now);
  const apiActive = snapshot.mandates.filter((m) => m.meter === "api");

  const caps: {
    scope: string;
    label: string;
    cap: number;
    spent: number;
    pauses: MandateSnap[];
  }[] = [];
  if (config.caps.monthTotalEur !== null) {
    caps.push({
      scope: "total",
      label: tr("all providers"),
      cap: config.caps.monthTotalEur,
      spent: snapshot.totalMonthEur,
      pauses: apiActive,
    });
  }
  for (const [provider, cap] of Object.entries(config.caps.monthByProviderEur)) {
    const row = snapshot.providerSpend.find((p) => p.provider === provider);
    const ids = new Set(row?.mandateIds ?? []);
    caps.push({
      scope: `provider:${provider}`,
      label: provider,
      cap,
      spent: row?.monthEur ?? 0,
      pauses: apiActive.filter((m) => ids.has(m.id)),
    });
  }

  for (const c of caps) {
    const pct = pctOf(c.spent, c.cap);
    const lvl = level(pct, t);
    if (!lvl) continue;
    const threshold = thresholdOf(lvl, t);
    const kind = c.scope === "total" ? "total" : "provider";
    const rule = `spend.cap.${kind}.month_${threshold}`;
    const amounts = spentOf(c.spent, c.cap);
    const hardStop = lvl === "pause" && !soft;
    const pause = hardStop
      ? pauseOf(
          c.pauses,
          config,
          tr("{rule}: {label} monthly limit {amounts}", { rule, label: c.label, amounts }),
          "paused_all",
        )
      : null;
    let summary: string;
    if (hardStop) {
      const n = pause?.mandateIds.length ?? 0;
      summary =
        n === 1
          ? tr("Monthly limit reached for {label} ({amounts}): 1 API mandate paused.", {
              label: c.label,
              amounts,
            })
          : tr("Monthly limit reached for {label} ({amounts}): {n} API mandates paused.", {
              label: c.label,
              amounts,
              n,
            });
    } else if (lvl === "pause") {
      summary = tr("Monthly limit exceeded for {label} ({amounts}), still soft: warning only.", {
        label: c.label,
        amounts,
      });
    } else {
      summary = tr("Monthly spend for {label} at {pct} of the limit ({amounts}).", {
        label: c.label,
        pct: formatPct(pct),
        amounts,
      });
    }
    out.push({
      rule,
      severity: hardStop ? "critical" : lvl === "pause" ? "alert" : lvl,
      mandateId: null,
      agentId: null,
      summary,
      detail: {
        scope: c.scope,
        spent_eur: c.spent,
        cap_eur: c.cap,
        pct: round2(pct),
        mode: soft ? "soft" : "hard",
      },
      dedupe: `${rule}:${c.scope}:${month}:${soft ? "soft" : "hard"}`,
      pause,
      repeatPause: hardStop,
    });
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* 3. Subscription windows: automation yields to the owner                    */
/* -------------------------------------------------------------------------- */

export const SUBSCRIPTION_PAUSE_PREFIX = "subscription_window";

function freshSample(snapshot: Snapshot, config: SentinelConfig) {
  const sample = snapshot.subscription;
  if (!sample) return null;
  if (ageMs(snapshot.now, sample.occurredAt) > config.subscription.maxSampleAgeMinutes * MINUTE) {
    return null;
  }
  return sample;
}

function windowsHigh(
  sample: NonNullable<Snapshot["subscription"]>,
  config: SentinelConfig,
): string | null {
  const parts: string[] = [];
  if (sample.fiveHourPct !== null && sample.fiveHourPct > config.subscription.fiveHourPct) {
    parts.push(
      `5h ${formatPct(sample.fiveHourPct)} > ${formatPct(config.subscription.fiveHourPct)}`,
    );
  }
  if (sample.sevenDayPct !== null && sample.sevenDayPct > config.subscription.sevenDayPct) {
    parts.push(
      `7d ${formatPct(sample.sevenDayPct)} > ${formatPct(config.subscription.sevenDayPct)}`,
    );
  }
  return parts.length === 0 ? null : parts.join(", ");
}

/** Pauses automated subscription mandates (e.g. `ci_claude`); never `mac_sessions`. */
export function subscriptionRule(snapshot: Snapshot, config: SentinelConfig): Finding[] {
  const sample = freshSample(snapshot, config);
  if (!sample) return [];
  const high = windowsHigh(sample, config);
  if (!high) return [];

  return snapshot.mandates
    .filter((m) => m.meter === "subscription" && m.status === "active" && !isExempt(m, config))
    .map((mandate) => ({
      rule: "subscription.window_high",
      severity: "digest" as const,
      mandateId: mandate.id,
      agentId: mandate.agentId,
      summary: tr(
        "Claude subscription above the limit ({high}): {mandate} paused to leave room for {owner}.",
        { high, mandate: mandateLabel(mandate) },
      ),
      detail: {
        five_hour_pct: sample.fiveHourPct,
        seven_day_pct: sample.sevenDayPct,
        sample_at: sample.occurredAt,
        resets_at: sample.resetsAt,
        seven_day_resets_at: sample.sevenDayResetsAt,
      },
      dedupe: `subscription.window_high:${mandate.id}:${mandate.statusChangedAt ?? mandate.createdAt}`,
      pause: pauseOf([mandate], config, `${SUBSCRIPTION_PAUSE_PREFIX}: ${high}`),
    }));
}

/** The window went back under the limits after a pause: say so (resuming is the owner's / the app's). */
export function windowResetRule(snapshot: Snapshot, config: SentinelConfig): Finding[] {
  const sample = freshSample(snapshot, config);
  if (!sample || windowsHigh(sample, config)) return [];

  return snapshot.mandates
    .filter(
      (m) =>
        m.status === "paused" &&
        m.pausedReason?.startsWith(SUBSCRIPTION_PAUSE_PREFIX) === true &&
        m.statusChangedAt !== null &&
        Date.parse(sample.occurredAt) > Date.parse(m.statusChangedAt),
    )
    .map((mandate) => ({
      rule: "subscription.window_reset",
      severity: "digest" as const,
      mandateId: mandate.id,
      agentId: mandate.agentId,
      summary: tr("Subscription window back under the limit: {mandate} can be resumed.", {
        mandate: mandateLabel(mandate),
      }),
      detail: {
        five_hour_pct: sample.fiveHourPct,
        seven_day_pct: sample.sevenDayPct,
        sample_at: sample.occurredAt,
      },
      dedupe: `subscription.window_reset:${mandate.id}:${mandate.statusChangedAt}`,
      pause: null,
    }));
}

/* -------------------------------------------------------------------------- */
/* 4. Runaways                                                                */
/* -------------------------------------------------------------------------- */

function activeById(snapshot: Snapshot): Map<string, MandateSnap> {
  return new Map(snapshot.mandates.filter((m) => m.status === "active").map((m) => [m.id, m]));
}

function exemptNote(mandate: MandateSnap, config: SentinelConfig): string {
  return isExempt(mandate, config)
    ? tr(" ({owner}'s sessions: logged only, no pause)")
    : tr(": paused");
}

export function taskLoopRule(snapshot: Snapshot, config: SentinelConfig): Finding[] {
  const active = activeById(snapshot);
  const hour = utcHourKey(snapshot.now);
  return snapshot.taskWork.flatMap((row) => {
    const mandate = active.get(row.mandateId);
    if (!mandate || row.count <= config.runaway.taskWorkPerHour) return [];
    return [
      {
        rule: "runaway.task_loop",
        severity: "alert" as const,
        mandateId: mandate.id,
        agentId: mandate.agentId,
        summary: tr("{mandate} worked the same task {count} times in the last hour{mandate2}.", {
          mandate: mandateLabel(mandate),
          count: row.count,
          mandate2: exemptNote(mandate, config),
        }),
        detail: { resource: row.resource, count: row.count, limit: config.runaway.taskWorkPerHour },
        dedupe: `runaway.task_loop:${mandate.id}:${row.resource}:${hour}`,
        pause: pauseOf([mandate], config, `runaway.task_loop: ${row.resource} ×${row.count}/h`),
      },
    ];
  });
}

export function tokensRule(snapshot: Snapshot, config: SentinelConfig): Finding[] {
  const active = activeById(snapshot);
  const r = config.runaway;
  const bucket = utcBucketKey(snapshot.now, 10);
  return snapshot.tokens.flatMap((row) => {
    if (row.lastMinute < r.tokensFloorPerMinute) return [];
    const history =
      row.median7d !== null && row.median7d > 0 && row.sampleMinutes >= r.tokensMinSampleMinutes;
    // With a history: above factor × the median. Without one (a new agent): above the ceiling.
    if (history && row.lastMinute <= r.tokensFactor * (row.median7d as number)) return [];
    if (!history && row.lastMinute <= r.tokensCeilingPerMinute) return [];
    const mandates = row.mandateIds.flatMap((id) => {
      const m = active.get(id);
      return m ? [m] : [];
    });
    const factor = history ? row.lastMinute / (row.median7d as number) : 0;
    const why = history
      ? tr("{lastMinute} tok/min = {value}× the 7-day median", {
          lastMinute: row.lastMinute,
          value: factor.toFixed(1),
        })
      : tr("{lastMinute} tok/min above the cap of {tokensCeilingPerMinute} (no history)", {
          lastMinute: row.lastMinute,
          tokensCeilingPerMinute: r.tokensCeilingPerMinute,
        });
    const pause = pauseOf(mandates, config, `runaway.tokens: ${why}`);
    return [
      {
        rule: "runaway.tokens",
        severity: "alert" as const,
        mandateId: mandates.length === 1 ? (mandates[0]?.id ?? null) : null,
        agentId: row.agentId,
        summary: tr("Agent {value} used {lastMinute} tokens in one minute ({value2}){value3}.", {
          value: row.agentId.slice(0, 8),
          lastMinute: row.lastMinute,
          value2: history
            ? tr("{value}× normal", { value: factor.toFixed(1) })
            : tr("no history, above the cap"),
          value3:
            pause === null
              ? ""
              : pause.mandateIds.length === 1
                ? tr(": 1 mandate paused")
                : tr(": {n} mandates paused", { n: pause.mandateIds.length }),
        }),
        detail: {
          last_minute: row.lastMinute,
          median_7d: row.median7d,
          sample_minutes: row.sampleMinutes,
          factor: round2(factor),
          ceiling: history ? null : r.tokensCeilingPerMinute,
          mandate_ids: row.mandateIds,
        },
        // Keyed on the burst's own minute: a burst seen across two 10-minute buckets is one finding.
        dedupe: `runaway.tokens:${row.agentId}:${row.peakMinute ?? bucket}`,
        pause,
      },
    ];
  });
}

export function taskFloodRule(snapshot: Snapshot, config: SentinelConfig): Finding[] {
  const active = activeById(snapshot);
  const r = config.runaway;
  const bucket = utcBucketKey(snapshot.now, r.taskFloodWindowMinutes);
  return snapshot.taskCreates.flatMap((row) => {
    const mandate = active.get(row.mandateId);
    if (!mandate || row.count <= r.tasksCreatedMax) return [];
    return [
      {
        rule: "runaway.task_flood",
        severity: "alert" as const,
        mandateId: mandate.id,
        agentId: mandate.agentId,
        summary: tr("{mandate} created {count} tasks in {taskFloodWindowMinutes} min{mandate2}.", {
          mandate: mandateLabel(mandate),
          count: row.count,
          taskFloodWindowMinutes: r.taskFloodWindowMinutes,
          mandate2: exemptNote(mandate, config),
        }),
        detail: {
          count: row.count,
          limit: r.tasksCreatedMax,
          window_minutes: r.taskFloodWindowMinutes,
        },
        dedupe: `runaway.task_flood:${mandate.id}:${bucket}`,
        pause: pauseOf(
          [mandate],
          config,
          tr("runaway.task_flood: {count} tasks in {taskFloodWindowMinutes} min", {
            count: row.count,
            taskFloodWindowMinutes: r.taskFloodWindowMinutes,
          }),
        ),
      },
    ];
  });
}

/* -------------------------------------------------------------------------- */
/* 5. Out-of-mandate: 3 refusals in 10 minutes (possible prompt injection)    */
/* -------------------------------------------------------------------------- */

export function outOfMandateRule(snapshot: Snapshot, config: SentinelConfig): Finding[] {
  const active = activeById(snapshot);
  const o = config.outOfMandate;
  const bucket = utcBucketKey(snapshot.now, o.windowMinutes);
  // Not a budget: the owner's day, the same day `daily` is counted over (pg-store.ts).
  const day = localDayKey(snapshot.now);
  return snapshot.refusals.flatMap((row) => {
    const mandate = active.get(row.mandateId);
    if (!mandate) return [];
    const total = row.audit + row.gateway;
    const daily = row.daily ?? 0;
    const out: Finding[] = [];
    if (total >= o.refusals) {
      out.push({
        rule: "mandate.out_of_scope",
        severity: "critical",
        mandateId: mandate.id,
        agentId: mandate.agentId,
        summary: tr(
          "{mandate}: {total} requests refused outside the mandate in {windowMinutes} min (possible prompt injection){mandate2}.",
          {
            mandate: mandateLabel(mandate),
            total,
            windowMinutes: o.windowMinutes,
            mandate2: exemptNote(mandate, config),
          },
        ),
        detail: {
          audit_refusals: row.audit,
          gateway_refusals: row.gateway,
          window_minutes: o.windowMinutes,
        },
        dedupe: `mandate.out_of_scope:${mandate.id}:${bucket}`,
        pause: pauseOf(
          [mandate],
          config,
          tr("mandate.out_of_scope: {total} refusals in {windowMinutes} min", {
            total,
            windowMinutes: o.windowMinutes,
          }),
        ),
      });
    } else if (daily >= o.dailyRefusals) {
      // Slow probing: under 3 per 10 minutes, but too many over the day.
      out.push({
        rule: "mandate.out_of_scope_daily",
        severity: "critical",
        mandateId: mandate.id,
        agentId: mandate.agentId,
        summary: tr(
          "{mandate}: {daily} requests refused outside the mandate today (slow probing?){mandate2}.",
          { mandate: mandateLabel(mandate), daily, mandate2: exemptNote(mandate, config) },
        ),
        detail: { daily_refusals: daily, limit: o.dailyRefusals },
        dedupe: `mandate.out_of_scope_daily:${mandate.id}:${day}`,
        pause: pauseOf(
          [mandate],
          config,
          tr("mandate.out_of_scope_daily: {daily} refusals today", { daily }),
        ),
      });
    }
    return out;
  });
}

/* -------------------------------------------------------------------------- */
/* 6. Unpriced model: tokens but €0 on the api meter                          */
/* -------------------------------------------------------------------------- */

export function unpricedRule(snapshot: Snapshot, config: SentinelConfig): Finding[] {
  const active = activeById(snapshot);
  // A once-a-day dedupe, not a budget: the owner's day.
  const day = localDayKey(snapshot.now);
  return snapshot.unpriced.flatMap((row) => {
    if (row.tokens <= 0) return [];
    const mandate = row.mandateId ? active.get(row.mandateId) : undefined;
    const model = row.model ?? "?";
    const pause = mandate
      ? pauseOf(
          [mandate],
          config,
          tr("cost.unpriced_model: {provider}/{model} has no price", {
            provider: row.provider,
            model,
          }),
        )
      : null;
    return [
      {
        rule: "cost.unpriced_model",
        severity: "critical" as const,
        mandateId: mandate?.id ?? null,
        agentId: mandate?.agentId ?? null,
        summary: tr(
          "Calls to {provider}/{model} with {tokens} tokens and 0 € cost: the model is not in the price table{value}.",
          {
            provider: row.provider,
            model,
            tokens: row.tokens,
            value: pause
              ? tr("; {value} paused", { value: mandateLabel(mandate as MandateSnap) })
              : "",
          },
        ),
        detail: {
          provider: row.provider,
          model: row.model,
          rows: row.rows,
          tokens: row.tokens,
          mandate_id: row.mandateId,
        },
        dedupe: `cost.unpriced_model:${row.mandateId ?? "none"}:${row.provider}:${model}:${day}`,
        pause,
      },
    ];
  });
}

/* -------------------------------------------------------------------------- */
/* 7. Liveness: ledger puller, reconciler, gateway                            */
/* -------------------------------------------------------------------------- */

const SERVICE_LABEL: Record<string, string> = {
  ledger_puller: tr("the ledger collector"),
  reconciler: tr("the gateway reconciler"),
};
/** After "No heartbeat": its own phrase, because Portuguese contracts the preposition. */
const SERVICE_OF: Record<string, string> = {
  ledger_puller: tr("from the ledger collector"),
  reconciler: tr("from the gateway reconciler"),
};

function heartbeatOf(snapshot: Snapshot, service: string): Heartbeat | undefined {
  return snapshot.heartbeats.find((h) => h.service === service);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 64 ? value : null;
}

/**
 * True while this sentinel process is within its start-up grace: a service
 * it has never seen is not reported yet. Counted from the process start the worker passes in, not
 * from the database, so a restart on an installed stack (where every service has beaten before) is
 * never quieter than it should be.
 */
function inStartupGrace(snapshot: Snapshot, config: SentinelConfig, context: RuleContext): boolean {
  const grace = config.liveness.startupGraceMinutes * MINUTE;
  if (context.startedAt === null || grace <= 0) return false;
  return snapshot.now.getTime() - context.startedAt.getTime() < grace;
}

export function livenessRule(
  snapshot: Snapshot,
  config: SentinelConfig,
  context: RuleContext = NO_RULE_CONTEXT,
): Finding[] {
  const stale = config.liveness.staleMinutes * MINUTE;
  const grace = inStartupGrace(snapshot, config, context);
  const out: Finding[] = [];

  for (const service of config.liveness.services) {
    const hb = heartbeatOf(snapshot, service);
    if (hb && ageMs(snapshot.now, hb.beatAt) < stale) continue;
    // Never seen, and the sentinel itself only just started: give it time (a fresh install starts
    // the sentinel before the reconciler's timer). One that beat and went silent is not covered.
    if (!hb && grace) continue;
    const minutes = hb ? Math.floor(ageMs(snapshot.now, hb.beatAt) / MINUTE) : null;
    out.push({
      rule: `liveness.${service}`,
      severity: "critical",
      mandateId: null,
      agentId: null,
      summary: hb
        ? tr("No heartbeat {value} for {minutes} min.", {
            value: SERVICE_OF[service] ?? tr("from {service}", { service }),
            minutes,
          })
        : tr("{value} never sent a heartbeat.", {
            value: capitalise(SERVICE_LABEL[service] ?? service),
          }),
      detail: {
        service,
        last_beat_at: hb?.beatAt ?? null,
        stale_minutes: config.liveness.staleMinutes,
      },
      // One event per service per hour while it stays down.
      dedupe: `liveness.${service}:${utcHourKey(snapshot.now)}`,
      pause: null,
    });
  }

  // The gateway itself: both the puller and the reconciler report when they last reached it.
  const reports = ["ledger_puller", "reconciler"]
    .map((service) => heartbeatOf(snapshot, service))
    .filter((hb): hb is Heartbeat => hb !== undefined);
  const configured = reports.some((hb) => str(hb.detail.gateway) !== "not_configured");
  if (configured) {
    const okTimes = reports
      .map((hb) => str(hb.detail.gateway_ok_at))
      .filter((at): at is string => at !== null && Number.isFinite(Date.parse(at)))
      .sort();
    const lastOk = okTimes.at(-1) ?? null;
    // The gateway never answered anyone yet: the same start-up grace as a service never seen.
    if (ageMs(snapshot.now, lastOk) >= stale && !(lastOk === null && grace)) {
      out.push({
        rule: "liveness.gateway",
        severity: "critical",
        mandateId: null,
        agentId: null,
        summary: lastOk
          ? tr("The model gateway has not responded for {value} min.", {
              value: Math.floor(ageMs(snapshot.now, lastOk) / MINUTE),
            })
          : tr("The model gateway has never responded to the collector or the reconciler."),
        detail: { last_ok_at: lastOk, stale_minutes: config.liveness.staleMinutes },
        dedupe: `liveness.gateway:${utcHourKey(snapshot.now)}`,
        pause: null,
      });
    }
  }

  // The ledger is behind: the puller reports it (cursor more than 10 min behind with a backlog).
  const puller = heartbeatOf(snapshot, "ledger_puller");
  if (puller && ageMs(snapshot.now, puller.beatAt) < stale && puller.detail.lagging === true) {
    const lag =
      typeof puller.detail.lag_minutes === "number" ? Math.round(puller.detail.lag_minutes) : null;
    out.push({
      rule: "liveness.ledger_lag",
      severity: "critical",
      mandateId: null,
      agentId: null,
      summary:
        lag === null
          ? tr("The ledger is behind: recent spend does not count toward budgets yet.")
          : tr("The ledger is {lag} min behind: recent spend does not count toward budgets yet.", {
              lag,
            }),
      detail: {
        lag_minutes: lag,
        cursor: str(puller.detail.cursor),
        limit_minutes: config.liveness.ledgerLagMinutes,
      },
      dedupe: `liveness.ledger_lag:${utcHourKey(snapshot.now)}`,
      pause: null,
    });
  }
  return out;
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/* -------------------------------------------------------------------------- */
/* 8. Gateway drift, as reported by the reconciler and the puller             */
/* -------------------------------------------------------------------------- */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

const DRIFT: Record<
  string,
  { rule: string; severity: Finding["severity"]; text: string; hourly?: boolean }
> = {
  ledger_gap_unchecked: {
    rule: "gateway.ledger_gap_unchecked",
    severity: "alert",
    text: tr("the ledger could not be read: the comparison with the gateway did not run"),
    hourly: true,
  },
  check_failed: {
    rule: "gateway.check_failed",
    severity: "alert",
    text: tr("a reconciler check did not run"),
    hourly: true,
  },
  orphan_key: {
    rule: "gateway.orphan_key",
    severity: "critical",
    text: tr("gateway key with no live mandate (disabled by the reconciler)"),
  },
  key_wider: {
    rule: "gateway.key_wider",
    severity: "critical",
    text: tr("gateway key wider than the mandate (disabled by the reconciler)"),
  },
  key_budget: {
    rule: "gateway.key_budget",
    severity: "critical",
    text: tr("gateway key without the mandate's € budgets (disabled by the reconciler)"),
  },
  key_missing: {
    rule: "gateway.key_missing",
    severity: "digest",
    text: tr("mandate with a recorded key that does not exist on the gateway"),
  },
  key_inactive: {
    rule: "gateway.key_inactive",
    severity: "digest",
    text: tr("active mandate with its gateway key disabled (resume on the Sentinel page)"),
  },
  key_mismatch: {
    rule: "gateway.key_mismatch",
    severity: "alert",
    text: tr("gateway key with more tokens/min than the mandate"),
  },
  key_bad_id: {
    rule: "gateway.key_bad_id",
    severity: "critical",
    text: tr("gateway key with an id the reconciler cannot manage"),
  },
  key_unparsed: {
    rule: "gateway.key_unparsed",
    severity: "critical",
    text: tr("gateway key the reconciler cannot read"),
  },
  keys_truncated: {
    rule: "gateway.keys_truncated",
    severity: "critical",
    text: tr("the gateway key list was not read to the end"),
  },
  ledger_gap: {
    rule: "gateway.ledger_gap",
    severity: "alert",
    text: tr("spend counted by the gateway differs from the ledger (unrecorded calls?)"),
  },
};

export function gatewayDriftRule(snapshot: Snapshot, config: SentinelConfig): Finding[] {
  const out: Finding[] = [];
  // A once-a-day dedupe, not a budget: the owner's day.
  const day = localDayKey(snapshot.now);
  const known = new Map(snapshot.mandates.map((m) => [m.id, m]));
  const fresh = (hb: Heartbeat | undefined): hb is Heartbeat =>
    hb !== undefined && ageMs(snapshot.now, hb.beatAt) < config.liveness.staleMinutes * MINUTE;

  const reconciler = heartbeatOf(snapshot, "reconciler");
  if (fresh(reconciler)) {
    const drift = Array.isArray(reconciler.detail.drift) ? reconciler.detail.drift : [];
    for (const entry of drift.slice(0, 50)) {
      if (entry === null || typeof entry !== "object") continue;
      const e = entry as Record<string, unknown>;
      const kind = str(e.kind);
      const spec = kind ? DRIFT[kind] : undefined;
      if (!spec) continue;
      const keyId = typeof e.key_id === "string" && KEY_ID_RE.test(e.key_id) ? e.key_id : null;
      const mandateId =
        typeof e.mandate_id === "string" && UUID_RE.test(e.mandate_id) ? e.mandate_id : null;
      const mandate = mandateId ? known.get(mandateId) : undefined;
      const check = typeof e.check === "string" && /^[a-z_]{1,40}$/.test(e.check) ? e.check : null;
      const subject = mandate
        ? mandateLabel(mandate)
        : keyId
          ? tr("key {id}", { id: keyId.slice(0, 12) })
          : (check ?? "?");
      out.push({
        rule: spec.rule,
        severity: spec.severity,
        mandateId: mandate?.id ?? null,
        agentId: mandate?.agentId ?? null,
        summary: `Gateway: ${spec.text} (${subject}).`,
        detail: {
          kind,
          key_id: keyId,
          mandate_id: mandateId,
          problems: safeList(e.problems),
          ...(typeof e.gateway_eur === "number" ? { gateway_eur: e.gateway_eur } : {}),
          ...(typeof e.ledger_eur === "number" ? { ledger_eur: e.ledger_eur } : {}),
          ...(check ? { check } : {}),
        },
        dedupe: `${spec.rule}:${keyId ?? mandateId ?? check ?? "?"}:${spec.hourly ? utcHourKey(snapshot.now) : day}`,
        pause: null,
      });
    }
    if (reconciler.detail.news_feed === true) {
      out.push({
        rule: "gateway.news_feed_on",
        severity: "alert",
        mandateId: null,
        agentId: null,
        summary: tr("The Bifrost news feed is on again (call leaving the gateway)."),
        detail: {},
        dedupe: `gateway.news_feed_on:${day}`,
        pause: null,
      });
    }
  }

  const puller = heartbeatOf(snapshot, "ledger_puller");
  if (fresh(puller)) {
    const dropped = puller.detail.logs_dropped;
    if (typeof dropped === "number" && Number.isFinite(dropped) && dropped > 0) {
      out.push({
        rule: "gateway.logs_dropped",
        severity: "alert",
        mandateId: null,
        agentId: null,
        summary:
          dropped === 1
            ? tr("The gateway lost 1 call record: the ledger may be incomplete.")
            : tr("The gateway lost {dropped} call records: the ledger may be incomplete.", {
                dropped,
              }),
        detail: { dropped },
        dedupe: `gateway.logs_dropped:${day}:${dropped}`,
        pause: null,
      });
    }
    // Spend through a key no mandate holds: the ledger refuses those rows (a gateway row needs its
    // mandate), so the puller counts them here instead of dropping them silently.
    // A check the puller could not run (e.g. the dropped-rows count): never a silent skip.
    for (const check of safeList(puller.detail.check_failures)) {
      out.push({
        rule: "gateway.check_failed",
        severity: "alert",
        mandateId: null,
        agentId: null,
        summary: tr("Gateway: a ledger collector check did not run ({check}).", { check }),
        detail: { source: "ledger_puller", check },
        dedupe: `gateway.check_failed:puller:${check}:${utcHourKey(snapshot.now)}`,
        pause: null,
      });
    }
    const unattributed = puller.detail.unattributed_eur;
    if (typeof unattributed === "number" && Number.isFinite(unattributed) && unattributed > 0) {
      out.push({
        rule: "gateway.unattributed_spend",
        severity: "alert",
        mandateId: null,
        agentId: null,
        summary: tr(
          "{unattributed} spent on the gateway with keys that have no mandate (not in the ledger).",
          { unattributed: formatEur(unattributed) },
        ),
        detail: { unattributed_eur: unattributed, rows: puller.detail.unattributed ?? null },
        dedupe: `gateway.unattributed_spend:${day}`,
        pause: null,
      });
    }
  }
  return out;
}

function safeList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string" && /^[a-z_]{1,40}$/.test(item))
    .slice(0, 10);
}

/* -------------------------------------------------------------------------- */
/* 9. Hardening drift: torrelume_guard.check_hardening() is the verdict           */
/* -------------------------------------------------------------------------- */

/**
 * The sentinel runs `torrelume_guard.check_hardening()` itself and its answer is the
 * single source of truth (pg_net reach, audit_log owners / ACL / column writers / triggers, the
 * event triggers, harden §4b's public-function allowlist, service_role on api_keys). A failure, or
 * a check that cannot run, is one `critical` finding, `hardening.check`; the catalogue facts the
 * sentinel reads itself are kept only for what they add: the details of that finding (every open
 * item at once, where check_hardening stops at the first) and the audit_log function body hashes,
 * which check_hardening does not verify (`hardening.audit_fn_hash`, its own finding).
 */
export function hardeningRule(snapshot: Snapshot, config: SentinelConfig): Finding[] {
  const h = snapshot.hardening;
  if (!h) return [];
  const expect = config.hardening;
  // A once-a-day dedupe, not a budget: the owner's day.
  const day = localDayKey(snapshot.now);
  const out: Finding[] = [];
  // Any failed hardening check is critical, and pushed outside the cap.
  const add = (rule: string, summary: string, detail: Record<string, unknown>) =>
    out.push({
      rule,
      severity: "critical",
      mandateId: null,
      agentId: null,
      summary,
      detail,
      dedupe: `${rule}:${day}:${fingerprint(detail)}`,
      pause: null,
    });

  const wrongBodies = Object.entries(expect.auditFnSha256)
    .filter(([fn, sha]) => h.auditFnSha256[fn] !== sha)
    .map(([fn]) => fn)
    .sort();
  if (wrongBodies.length > 0) {
    add(
      "hardening.audit_fn_hash",
      tr("audit_log: the body of {value} changed.", { value: wrongBodies.join(", ") }),
      {
        functions: wrongBodies,
        sha256: Object.fromEntries(wrongBodies.map((fn) => [fn, h.auditFnSha256[fn] ?? null])),
      },
    );
  }
  if (h.guard.ok) return out;

  // The details: everything open that the catalogue shows, in check_hardening's order.
  const issues: Record<string, unknown> = {};
  const said: string[] = [];
  if (h.netPresent && h.netReachableBy.length > 0) {
    const roles = [...h.netReachableBy].sort();
    issues.pg_net_roles = roles;
    said.push(tr("pg_net accessible to {value}", { value: roles.join(", ") }));
  }
  const wrongOwners = Object.entries(h.auditOwners)
    .filter(([, owner]) => owner !== expect.auditOwner)
    .map(([object, owner]) => `${object}=${owner ?? "missing"}`)
    .sort();
  if (wrongOwners.length > 0) {
    issues.audit_owners = wrongOwners;
    said.push(tr("audit_log with the wrong owner ({value})", { value: wrongOwners.join(", ") }));
  }
  if (expect.auditAcl !== null && !sameSet(h.auditAcl, expect.auditAcl)) {
    issues.audit_acl = { acl: h.auditAcl, expected: expect.auditAcl };
    said.push(tr("audit_log permissions differ from the script's"));
  }
  if (h.auditColumnWriters.length > 0) {
    issues.audit_column_writers = [...h.auditColumnWriters].sort();
    said.push(
      tr("{value} can write audit_log columns", { value: h.auditColumnWriters.join(", ") }),
    );
  }
  const triggers = Object.entries(h.auditTriggers).filter(([, enabled]) => enabled !== "A");
  if (triggers.length > 0) {
    issues.audit_triggers = Object.fromEntries(triggers);
    said.push(
      tr("trigger {value} (expected A)", {
        value: triggers.map(([t, e]) => `${t} ${e ?? tr("missing")}`).join(", "),
      }),
    );
  }
  const guards = Object.entries(h.eventTriggers).filter(
    ([, t]) => t === null || t.enabled !== "A" || t.owner !== expect.auditOwner,
  );
  if (guards.length > 0) {
    issues.event_triggers = Object.fromEntries(guards);
    said.push(
      tr("event trigger {value} missing or changed", {
        value: guards.map(([name]) => name).join(", "),
      }),
    );
  }
  const message = h.guard.message ?? tr("no response");
  add(
    "hardening.check",
    tr("Hardening: torrelume_guard.check_hardening() failed ({message}){value}.", {
      message,
      value: said.length > 0 ? tr("; also: {value}", { value: said.join("; ") }) : "",
    }),
    { message, ...issues },
  );
  return out;
}

function sameSet(actual: readonly string[] | null, expected: readonly string[]): boolean {
  if (actual === null) return false;
  const a = [...actual].sort();
  const e = [...expected].sort();
  return a.length === e.length && a.every((item, i) => item === e[i]);
}

/** A short, stable fingerprint of what was observed, so a changed observation is a new event. */
function fingerprint(detail: Record<string, unknown>): string {
  const text = JSON.stringify(detail);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/* -------------------------------------------------------------------------- */
/* 10. Mail asked for by a key that is not Atlas's (ADR-0026 D6, A1)          */
/* -------------------------------------------------------------------------- */

/**
 * Only Atlas's mail key may use the mail routes; the database refuses every other key
 * with `not_mail_key` and writes the refusal. One such row is already a sign that a key
 * leaked or a profile was set up wrong, so the first is `critical`. The sentinel has no lever on a
 * global key (it can only pause mandates): the owner revokes it in Definições, or presses "Parar tudo".
 *
 * One finding per key per day of the owner's, keyed on the day of its newest refusal, so the 15-minute
 * look-back across midnight neither repeats yesterday's event nor misses a late one.
 */
export function mailNonAtlasKeyRule(snapshot: Snapshot): Finding[] {
  return (snapshot.mailRefusals ?? []).flatMap((row) => {
    if (row.count <= 0) return [];
    // `gsk_…` is redacted in everything the sentinel writes; the part after it is what Definições
    // shows as the key's prefix, and it is not a secret.
    const tail = row.keyPrefix?.replace(/^gsk_/, "") ?? null;
    const who = tail ? tr("key {tail}…", { tail }) : tr("a key with no prefix");
    const day = localDayKey(new Date(row.lastAt));
    return [
      {
        rule: "mail.non_atlas_key",
        severity: "critical" as const,
        mandateId: null,
        agentId: row.agentId,
        summary: tr(
          "Mail: {who} asked for mail access {value} and was refused (only the Atlas key can). Revoke it in Settings if this was not expected.",
          { who, value: row.count === 1 ? tr("1 time") : tr("{n} times", { n: row.count }) },
        ),
        detail: {
          key_prefix_tail: tail,
          agent_id: row.agentId,
          refusals: row.count,
          last_at: row.lastAt,
        },
        dedupe: `mail.non_atlas_key:${tail ?? row.agentId ?? "none"}:${day}`,
        pause: null,
      },
    ];
  });
}

/* -------------------------------------------------------------------------- */
/* 11. Expiry (digest only; the briefing lists them)                          */
/* -------------------------------------------------------------------------- */

export function expiringMandates(
  mandates: readonly Pick<MandateSnap, "id" | "status" | "expiresAt">[],
  now: Date,
  withinDays: number,
) {
  const limit = now.getTime() + withinDays * DAY;
  return mandates
    .filter(
      (m) => (m.status === "active" || m.status === "paused") && Date.parse(m.expiresAt) <= limit,
    )
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
}

/* -------------------------------------------------------------------------- */

/** A rule: the snapshot, the config and the process context in, findings out. */
export type Rule = (snapshot: Snapshot, config: SentinelConfig, context: RuleContext) => Finding[];

export const RULES: readonly Rule[] = [
  spendRule,
  capRule,
  subscriptionRule,
  windowResetRule,
  taskLoopRule,
  tokensRule,
  taskFloodRule,
  outOfMandateRule,
  unpricedRule,
  livenessRule,
  gatewayDriftRule,
  hardeningRule,
  mailNonAtlasKeyRule,
];

/**
 * Every rule over one snapshot. A rule that throws (a bug, not data: the inputs are typed) is
 * reported as an error string and the others still run, so one broken rule cannot blind the rest.
 */
export function evaluate(
  snapshot: Snapshot,
  config: SentinelConfig,
  context: RuleContext = NO_RULE_CONTEXT,
): { findings: Finding[]; errors: string[] } {
  const findings: Finding[] = [];
  const errors: string[] = [];
  for (const rule of RULES) {
    try {
      findings.push(...rule(snapshot, config, context));
    } catch (error) {
      errors.push(`${rule.name}: ${error instanceof Error ? error.message : "error"}`);
    }
  }
  return {
    findings: findings.map((f) => ({ ...f, summary: redactSecrets(f.summary).slice(0, 300) })),
    errors,
  };
}

function round2(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 9999;
}
