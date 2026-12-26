/**
 * The gateway reconciler (ADR-0021 D4): the database is the truth
 * about mandates, and the torrelume app, the only holder of the Bifrost admin credential, makes the
 * gateway follow it. `/api/cron/gateway-reconcile` runs this every minute (systemd timer), and the
 * kill-switch action runs it once right away.
 *
 * It only ever takes access away:
 *   - mandate paused                       → disable its virtual key (`PUT is_active:false`);
 *   - mandate revoked or expired           → delete its key;
 *   - key held by no live mandate          → disable it, drift `orphan_key` (critical); except a key
 *     named `m-<mandate uuid>` whose mandate is an active api mandate with no key bound yet: the app
 *     creates the key and binds its id in two steps, and this loop must not
 *     disable it in between. Its value exists only inside that create call (never stored, and a
 *     failed bind deletes the key), so such a key grants nothing until it is bound; it is still
 *     checked against the mandate (wider = disabled), and once the mandate is bound to another
 *     key, paused, revoked or expired, it is an orphan like any other;
 *   - key wider than its active mandate    → disable it, drift `key_wider` (critical): a wildcard
 *     model, a model outside the mandate, an expiry after the mandate's, a subscription key that
 *     may use a provider key;
 *   - api key whose € budgets are not the mandate's → disable it, drift `key_budget` (critical,
 *     fail closed): a `1d` budget exactly when the mandate has `eur_per_day`, a
 *     `1M` budget exactly when it has `eur_per_month`, each equal to the mandate's figure (float
 *     noise tolerated, `budgetsOffMandate`). A budget that is missing, unreadable, higher, lower or
 *     doubled all count: the database is the truth, and a key that does not carry its numbers is
 *     not trusted to stop spend. Same for a key pending its bind;
 *   - tokens/min above the mandate's       → drift `key_mismatch` (alert), not disabled (budgets,
 *     not the rate limit, are what stop spend);
 *   - an active mandate whose key is inactive → drift `key_inactive` (digest): resuming is the owner's
 *     action on the Sentinela page, never this loop's;
 *   - a mandate whose registered key is gone → drift `key_missing` (digest).
 * Creating or enabling a key is not in this module and not in the Bifrost client it uses.
 *
 * Drift is not written as events here (only the sentinel writes sentinel_events): it goes into
 * the reconciler's heartbeat detail, which the sentinel turns into events. Nothing from a Bifrost
 * response is logged or returned: the client hands over ids and limits only, and the log lines
 * here carry counts, kinds and ids.
 */
import type { MandateStatus, UsageMeter } from "@/lib/contracts/mandate";

import {
  BifrostError,
  type BifrostAdmin,
  type VirtualKeyInfo,
  type VirtualKeyList,
} from "./bifrost";
import { describeError } from "./redact";

export interface GatewayMandate {
  readonly id: string;
  readonly status: MandateStatus;
  readonly meter: UsageMeter;
  readonly expiresAt: string;
  readonly allowedModels: readonly string[];
  readonly eurPerDay: number | null;
  readonly eurPerMonth: number | null;
  readonly tokensPerMinute: number | null;
  readonly gatewayKeyId: string | null;
}

export type DriftKind =
  | "orphan_key"
  | "key_wider"
  | "key_budget"
  | "key_mismatch"
  | "key_inactive"
  | "key_missing"
  | "key_bad_id"
  | "key_unparsed"
  | "keys_truncated"
  | "ledger_gap"
  | "ledger_gap_unchecked"
  | "check_failed";

export interface DriftEntry {
  readonly kind: DriftKind;
  readonly key_id?: string;
  readonly mandate_id?: string;
  readonly problems?: readonly string[];
  readonly gateway_eur?: number;
  readonly ledger_eur?: number;
  readonly count?: number;
  /** check_failed: which check could not run (previous_state, news_feed). */
  readonly check?: string;
}

export interface ReconcileAction {
  readonly kind: "disable" | "delete";
  readonly keyId: string;
  readonly mandateId: string | null;
  readonly why: "paused" | "revoked" | "expired" | "orphan" | "wider" | "budget";
}

export interface ReconcilePlan {
  readonly actions: readonly ReconcileAction[];
  readonly drift: readonly DriftEntry[];
}

/** Slack on expiry comparisons (clock skew between the database and the gateway). */
const EXPIRY_SLACK_MS = 60_000;
const MAX_DRIFT_IN_HEARTBEAT = 50;

function modelInside(provider: string, model: string, allowed: ReadonlySet<string>): boolean {
  return allowed.has(model) || allowed.has(`${provider}/${model}`);
}

/** Why a key grants more than its mandate (empty = it does not). */
export function widerThanMandate(key: VirtualKeyInfo, mandate: GatewayMandate): string[] {
  const problems = new Set<string>();
  const allowed = new Set(mandate.allowedModels);
  // A key without provider configs is not limited to any provider.
  if (key.providers.length === 0) problems.add("no_provider_restriction");
  for (const p of key.providers) {
    if (p.allowedModels.length === 0 || p.allowedModels.includes("*"))
      problems.add("wildcard_model");
    for (const model of p.allowedModels) {
      if (model !== "*" && !modelInside(p.provider, model, allowed))
        problems.add("model_outside_mandate");
    }
    if (mandate.meter === "subscription" && p.keyIds !== null && p.keyIds.length > 0) {
      problems.add("subscription_key_ids");
    }
  }
  const keyExpiry = key.expiresAt ? Date.parse(key.expiresAt) : Number.NaN;
  if (!Number.isFinite(keyExpiry) || keyExpiry > Date.parse(mandate.expiresAt) + EXPIRY_SLACK_MS) {
    problems.add("expires_after_mandate");
  }
  return [...problems].sort();
}

/** € a budget may differ from the mandate's by before it is a mismatch (a millionth of a euro). */
export const BUDGET_TOLERANCE_EUR = 1e-6;

/** Equal within float noise: an absolute millionth of a euro, or one part in 10^9 of large sums. */
export function sameEur(a: number, b: number): boolean {
  return (
    Math.abs(a - b) <= Math.max(BUDGET_TOLERANCE_EUR, 1e-9 * Math.max(Math.abs(a), Math.abs(b)))
  );
}

/**
 * Why an api key's € budgets are not its mandate's (empty = they are). Fail
 * closed: the key is disabled for any of these. Per period (`1d` for `eur_per_day`, `1M` for
 * `eur_per_month`, the two `virtualKeySpec` creates):
 *   - `<period>_budget_missing`    the mandate sets it, the key has no budget with that reset;
 *   - `<period>_budget_mismatch`   the key's limit differs (higher or lower), or it has more than one;
 *   - `<period>_budget_unexpected` the key has one the mandate does not set.
 * A budget whose limit or reset Bifrost returned unreadable is not in `key.budgets` (bifrost.ts),
 * so it counts as missing. Budgets with other resets only restrict further and are not compared.
 */
export function budgetsOffMandate(key: VirtualKeyInfo, mandate: GatewayMandate): string[] {
  if (mandate.meter !== "api") return [];
  const problems: string[] = [];
  const periods = [
    { name: "day", reset: /^1d$/i, want: mandate.eurPerDay },
    { name: "month", reset: /^1M$/, want: mandate.eurPerMonth },
  ] as const;
  for (const period of periods) {
    const { name, reset } = period;
    // A figure the database handed over as a numeric string still compares; an unreadable one
    // (NaN) matches no budget, so the key is disabled rather than trusted.
    const want = period.want === null ? null : Number(period.want);
    const limits = key.budgets.filter((b) => reset.test(b.resetDuration)).map((b) => b.maxLimit);
    if (want === null) {
      if (limits.length > 0) problems.push(`${name}_budget_unexpected`);
    } else if (limits.length === 0) {
      problems.push(`${name}_budget_missing`);
    } else if (limits.length > 1 || !sameEur(limits[0] as number, want)) {
      problems.push(`${name}_budget_mismatch`);
    }
  }
  return problems;
}

/** Limits above the mandate's that are flagged, not acted on: tokens per minute. */
export function limitsAboveMandate(key: VirtualKeyInfo, mandate: GatewayMandate): string[] {
  if (mandate.meter !== "api") return [];
  const problems: string[] = [];
  if (
    mandate.tokensPerMinute !== null &&
    (key.tokenMaxLimit === null || key.tokenMaxLimit > mandate.tokensPerMinute)
  ) {
    problems.push("tokens_per_minute");
  }
  return problems;
}

/** `m-<uuid>`, or `m-<uuid>-<suffix>` when a repair found the plain name taken (gateway-grant). */
const PENDING_NAME_RE =
  /^m-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:-[a-z0-9]{1,16})?$/;

/**
 * The mandate a not-yet-bound key was created for: the key's name points at an active, unexpired api
 * mandate that has no gateway key id. Null for anything else (that key is an orphan).
 */
export function pendingBindMandate(
  key: VirtualKeyInfo,
  byId: ReadonlyMap<string, GatewayMandate>,
  now: Date,
): GatewayMandate | null {
  const match = key.name === null ? null : PENDING_NAME_RE.exec(key.name);
  const mandate = match?.[1] === undefined ? undefined : byId.get(match[1]);
  if (
    mandate === undefined ||
    mandate.meter !== "api" ||
    mandate.status !== "active" ||
    mandate.gatewayKeyId !== null ||
    !(Date.parse(mandate.expiresAt) > now.getTime())
  ) {
    return null;
  }
  return mandate;
}

export function planReconcile(
  mandates: readonly GatewayMandate[],
  keys: readonly VirtualKeyInfo[],
  now: Date,
  /** False when the key list was not read to its end: then a "missing" key may just be unread. */
  listComplete = true,
): ReconcilePlan {
  const byKey = new Map<string, GatewayMandate>();
  for (const m of mandates) if (m.gatewayKeyId) byKey.set(m.gatewayKeyId, m);
  const byId = new Map(mandates.map((m) => [m.id.toLowerCase(), m]));
  const actions: ReconcileAction[] = [];
  const drift: DriftEntry[] = [];

  for (const key of keys) {
    const mandate = byKey.get(key.id);
    const active = key.isActive !== false;
    if (!mandate) {
      // Created by the app a moment ago, its id not bound yet: not an orphan, but never wider.
      const pending = pendingBindMandate(key, byId, now);
      if (pending) {
        const wider = widerThanMandate(key, pending);
        if (wider.length > 0) {
          if (active)
            actions.push({ kind: "disable", keyId: key.id, mandateId: pending.id, why: "wider" });
          drift.push({
            kind: "key_wider",
            key_id: key.id,
            mandate_id: pending.id,
            problems: wider,
          });
          continue;
        }
        const budgets = budgetsOffMandate(key, pending);
        if (budgets.length > 0) {
          if (active)
            actions.push({ kind: "disable", keyId: key.id, mandateId: pending.id, why: "budget" });
          drift.push({
            kind: "key_budget",
            key_id: key.id,
            mandate_id: pending.id,
            problems: budgets,
          });
        }
        continue;
      }
      if (active) {
        actions.push({ kind: "disable", keyId: key.id, mandateId: null, why: "orphan" });
        drift.push({ kind: "orphan_key", key_id: key.id });
      }
      continue;
    }
    const expired = mandate.status === "expired" || Date.parse(mandate.expiresAt) <= now.getTime();
    if (mandate.status === "revoked" || expired) {
      actions.push({
        kind: "delete",
        keyId: key.id,
        mandateId: mandate.id,
        why: mandate.status === "revoked" ? "revoked" : "expired",
      });
      continue;
    }
    if (mandate.status === "paused") {
      if (active)
        actions.push({ kind: "disable", keyId: key.id, mandateId: mandate.id, why: "paused" });
      continue;
    }
    // active mandate
    const wider = widerThanMandate(key, mandate);
    if (wider.length > 0) {
      if (active)
        actions.push({ kind: "disable", keyId: key.id, mandateId: mandate.id, why: "wider" });
      drift.push({ kind: "key_wider", key_id: key.id, mandate_id: mandate.id, problems: wider });
      continue;
    }
    // Fail closed on budgets: reported while the key stays disabled, like key_wider, so the
    // reason is not lost behind key_inactive; never re-enabled here.
    const budgets = budgetsOffMandate(key, mandate);
    if (budgets.length > 0) {
      if (active)
        actions.push({ kind: "disable", keyId: key.id, mandateId: mandate.id, why: "budget" });
      drift.push({ kind: "key_budget", key_id: key.id, mandate_id: mandate.id, problems: budgets });
      continue;
    }
    if (!active) {
      drift.push({ kind: "key_inactive", key_id: key.id, mandate_id: mandate.id });
      continue;
    }
    const limits = limitsAboveMandate(key, mandate);
    if (limits.length > 0) {
      drift.push({
        kind: "key_mismatch",
        key_id: key.id,
        mandate_id: mandate.id,
        problems: limits,
      });
    }
  }

  const present = new Set(keys.map((k) => k.id));
  for (const m of listComplete ? mandates : []) {
    if (
      (m.status === "active" || m.status === "paused") &&
      m.gatewayKeyId &&
      !present.has(m.gatewayKeyId)
    ) {
      drift.push({ kind: "key_missing", mandate_id: m.id });
    }
  }
  return { actions, drift };
}

/* -------------------------------------------------------------------------- */
/* one run                                                                    */
/* -------------------------------------------------------------------------- */

export type GatewayState =
  | "ok"
  | "not_configured"
  | "unreachable"
  | "timeout"
  | "auth_failed"
  | "http_error"
  | "bad_response"
  | "db_error";

export interface ReconcileDeps {
  /**
   * Every mandate that has (or had) a gateway key, and every active api mandate without one yet
   * (so a key created for it a moment ago is not taken for an orphan).
   */
  readonly loadMandates: () => Promise<GatewayMandate[]>;
  /** Null when LLM_ADMIN_URL / user / password are not configured. */
  readonly admin: BifrostAdmin | null;
  /** The reconciler's previous heartbeat detail (gateway_ok_at and the ledger-gap streaks). */
  readonly previousDetail: () => Promise<Record<string, unknown> | null>;
  /** € on the api meter recorded in the ledger for a mandate since an instant (ledger_spend_since). */
  readonly ledgerSpendSince: (mandateId: string, since: string) => Promise<number>;
  readonly heartbeat: (detail: Record<string, unknown>) => Promise<void>;
  readonly now: () => Date;
  readonly log: (event: string, fields: Record<string, unknown>) => void;
}

export interface ReconcileOutcome {
  readonly gateway: GatewayState;
  readonly keys: number;
  readonly disabled: number;
  readonly deleted: number;
  readonly failed: number;
  readonly drift: number;
}

/** A gap is real above €0.01 and above 1 % of the larger of the two. */
export const LEDGER_GAP_MIN_EUR = 0.01;
export const LEDGER_GAP_RATIO = 0.01;
/** … and only once it has lasted this many runs in a row (a call that just ended is not a gap). */
export const LEDGER_GAP_RUNS = 3;

export function isLedgerGap(gatewayEur: number, ledgerEur: number): boolean {
  const diff = Math.abs(gatewayEur - ledgerEur);
  return diff > LEDGER_GAP_MIN_EUR && diff > LEDGER_GAP_RATIO * Math.max(gatewayEur, ledgerEur);
}

export async function runReconcile(deps: ReconcileDeps): Promise<ReconcileOutcome> {
  const now = deps.now();
  const empty = { keys: 0, disabled: 0, deleted: 0, failed: 0, drift: 0 };

  const beat = async (detail: Record<string, unknown>): Promise<void> => {
    try {
      await deps.heartbeat({ at: now.toISOString(), ...detail });
    } catch (error) {
      deps.log("reconcile.heartbeat_failed", { error: describeError(error, 120) });
    }
  };
  // Checks that could not run are failures, never silent skips: each becomes drift and ok:false.
  const checkFailures: string[] = [];
  let previous: Record<string, unknown> | null = null;
  try {
    previous = await deps.previousDetail();
  } catch (error) {
    previous = null;
    // Without the previous detail the ledger-gap streaks cannot accumulate.
    checkFailures.push("previous_state");
    deps.log("reconcile.previous_read_failed", { error: describeError(error, 120) });
  }
  const previousOk = typeof previous?.gateway_ok_at === "string" ? previous.gateway_ok_at : null;

  if (!deps.admin) {
    await beat({ ok: true, gateway: "not_configured" });
    return { gateway: "not_configured", ...empty };
  }

  let mandates: GatewayMandate[];
  try {
    mandates = await deps.loadMandates();
  } catch (error) {
    // Never act on a failed read: an empty list would make every key look like an orphan.
    deps.log("reconcile.db_failed", { error: describeError(error, 120) });
    await beat({ ok: false, gateway: "db_error", gateway_ok_at: previousOk });
    return { gateway: "db_error", ...empty };
  }

  let list: VirtualKeyList;
  try {
    list = await deps.admin.listVirtualKeys();
  } catch (error) {
    const kind = error instanceof BifrostError ? error.kind : "unreachable";
    deps.log("reconcile.gateway_failed", { gateway: kind });
    await beat({ ok: false, gateway: kind, gateway_ok_at: previousOk });
    return { gateway: kind, ...empty };
  }
  const keys = list.keys;

  const plan = planReconcile(mandates, keys, now, list.complete);
  const drift: DriftEntry[] = [...plan.drift];
  // Never drop a key silently: what the client could not use is drift too.
  for (const id of list.badIds) drift.push({ kind: "key_bad_id", key_id: safeKeyLabel(id) });
  if (list.unparsed > 0) drift.push({ kind: "key_unparsed", count: list.unparsed });
  if (!list.complete) drift.push({ kind: "keys_truncated", count: keys.length });

  let disabled = 0;
  let deleted = 0;
  let failed = 0;
  for (const action of plan.actions) {
    try {
      if (action.kind === "disable") {
        await deps.admin.disableVirtualKey(action.keyId);
        disabled += 1;
      } else {
        await deps.admin.deleteVirtualKey(action.keyId);
        deleted += 1;
      }
      deps.log("reconcile.action", {
        action: action.kind,
        why: action.why,
        key_id: action.keyId,
        mandate_id: action.mandateId,
      });
    } catch (error) {
      failed += 1;
      deps.log("reconcile.action_failed", {
        action: action.kind,
        key_id: action.keyId,
        gateway: error instanceof BifrostError ? error.kind : "error",
      });
    }
  }

  // Ledger gap: what the gateway counted against each live key's budget since its own last reset,
  // against what the ledger recorded for that mandate since the same instant.
  const byKey = new Map(
    mandates.filter((m) => m.gatewayKeyId).map((m) => [m.gatewayKeyId as string, m]),
  );
  const prevStreaks = streaksOf(previous?.ledger_gap_streak);
  const streaks: Record<string, number> = {};
  let ledgerReadFailures = 0;
  for (const key of keys) {
    const mandate = byKey.get(key.id);
    if (
      !mandate ||
      mandate.meter !== "api" ||
      (mandate.status !== "active" && mandate.status !== "paused")
    )
      continue;
    const budget = [...key.budgets]
      .filter(
        (b) =>
          b.currentUsage !== null &&
          b.lastReset !== null &&
          Number.isFinite(Date.parse(b.lastReset)),
      )
      .sort((x, y) => Date.parse(x.lastReset as string) - Date.parse(y.lastReset as string))[0];
    if (!budget) continue;
    let ledgerEur: number;
    try {
      ledgerEur = await deps.ledgerSpendSince(
        mandate.id,
        new Date(Date.parse(budget.lastReset as string)).toISOString(),
      );
    } catch (error) {
      // Not a silent skip: the gap check did not run for this key. Report it, fail the beat, and
      // keep the key's streak as it was (a failed read is neither a gap nor the end of one).
      ledgerReadFailures += 1;
      drift.push({ kind: "ledger_gap_unchecked", key_id: key.id, mandate_id: mandate.id });
      if (prevStreaks[key.id] !== undefined) streaks[key.id] = prevStreaks[key.id] as number;
      deps.log("reconcile.ledger_read_failed", {
        mandate_id: mandate.id,
        error: describeError(error, 120),
      });
      continue;
    }
    const gatewayEur = budget.currentUsage as number;
    if (!isLedgerGap(gatewayEur, ledgerEur)) continue;
    const run = (prevStreaks[key.id] ?? 0) + 1;
    streaks[key.id] = run;
    if (run >= LEDGER_GAP_RUNS) {
      drift.push({
        kind: "ledger_gap",
        key_id: key.id,
        mandate_id: mandate.id,
        gateway_eur: Math.round(gatewayEur * 1e6) / 1e6,
        ledger_eur: Math.round(ledgerEur * 1e6) / 1e6,
      });
    }
  }

  let newsFeed: boolean | null = null;
  try {
    newsFeed = await deps.admin.newsFeedEnabled();
  } catch {
    newsFeed = null;
    checkFailures.push("news_feed");
  }
  for (const check of checkFailures) drift.push({ kind: "check_failed", check });

  await beat({
    ok:
      failed === 0 &&
      list.complete &&
      list.badIds.length === 0 &&
      list.unparsed === 0 &&
      ledgerReadFailures === 0 &&
      checkFailures.length === 0,
    gateway: "ok",
    gateway_ok_at: now.toISOString(),
    keys: keys.length,
    disabled,
    deleted,
    failed,
    news_feed: newsFeed,
    drift: drift.slice(0, MAX_DRIFT_IN_HEARTBEAT),
    ledger_gap_streak: streaks,
    ledger_read_failures: ledgerReadFailures,
    check_failures: checkFailures,
  });
  return { gateway: "ok", keys: keys.length, disabled, deleted, failed, drift: drift.length };
}

function streaksOf(value: unknown): Record<string, number> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      (entry): entry is [string, number] =>
        typeof entry[1] === "number" && Number.isFinite(entry[1]),
    ),
  );
}

/** A key id that failed KEY_ID_RE, made safe to store and show (never used in a URL). */
function safeKeyLabel(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, "?").slice(0, 100) || "?";
}
