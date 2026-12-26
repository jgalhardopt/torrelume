/**
 * The LLM gateway's ledger: every call through the LLM gateway becomes one
 * `usage_ledger` row. The puller is its own process, holding only `torrelume_gateway` database
 * credentials (record_usage, gateway_key_context, ledger_heartbeat; nothing else) and NO Bifrost
 * credential: it reads `/api/logs` through `torrelume-llm-ledger-proxy`, an Envoy that allows exactly
 * `GET /api/logs` and `/api/logs/dropped` and injects the admin auth itself.
 *
 * Long calls. Bifrost stamps a row with the call's START time and may show it
 * as non-final (`processing`, no usage yet) until the call ends. So:
 *   - every pass re-reads from `cursor − 20 min` (the front door cuts every stream at 15 min,
 *     `max_stream_duration: 900s`, so no call outlives the overlap);
 *   - only final rows are recorded (record_usage keeps the first version of a row and refuses a
 *     different second one), and the cursor never moves past the oldest non-final row; a row still
 *     non-final 30 min after it started is taken as it is (Bifrost lost its end);
 *   - the cursor never moves backwards.
 * Bursts. Pages are read by `(timestamp, id)` keyset (start_time = the last row's own timestamp,
 * rows already seen at that instant skipped), not by offset, and a pass continues across ticks
 * until the window is drained (a per-tick time budget, then the next tick resumes at the same key).
 * A cursor more than 10 min behind with a backlog, or more than 25 min behind at all, is reported
 * as `lagging` (heartbeat ok:false, the sentinel's `liveness.ledger_lag`).
 *
 * Mapping,.1's final record_usage in mind:
 *   - mandate and meter from `gateway_key_context(virtual_key_id)` (mandates.gateway_key_id is
 *     authoritative; a key name is never trusted). A row with no mandate cannot be recorded (a
 *     gateway row needs its mandate): it is counted as unattributed (rows and €) in the heartbeat,
 *     and the sentinel alerts on it, instead of being dropped silently;
 *   - occurred_at is Bifrost's log time; rows outside −34 days … +5 minutes are skipped;
 *   - a NaN, infinite or negative cost is never a cost (error row at €0, tokens kept, so the
 *     unpriced-model rule sees it); a broken token count makes an error row with no tokens;
 *   - subscription calls carry no €; refusals map to refused_budget / refused_rate / refused_mandate
 *     / refused_paused (`classifyOutcome`, Bifrost's refusal types below).
 */
import type { UsageOutcome } from "@/lib/contracts/ledger";
import type { UsageMeter } from "@/lib/contracts/mandate";

import type { BifrostAdmin, BifrostLogRow } from "./bifrost";
import { BifrostError } from "./bifrost";
import { describeError } from "./redact";

export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,119}$/;
const PROVIDER_RE = /^[a-z][a-z0-9_-]{1,39}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MINUTE = 60_000;
export const LEDGER_PAGE = 500;
/** Every pass re-reads this far behind the cursor (> the front door's 15 min stream ceiling). */
export const LEDGER_OVERLAP_MS = 20 * MINUTE;
export const LEDGER_LAG_MS = 30_000;
/** First run with no cursor: look back this far. */
export const LEDGER_BACKFILL_MS = 7 * 24 * 60 * MINUTE;
/** record_usage refuses rows older than 35 days; stay a day inside that. */
export const LEDGER_MAX_AGE_MS = 34 * 24 * 60 * MINUTE;
/** A single call costing more than this is not believable: recorded as an error, not a cost. */
export const LEDGER_MAX_CALL_EUR = 1000;
/** A row still non-final this long after it started is recorded as it is. */
export const LEDGER_NONFINAL_GIVEUP_MS = 30 * MINUTE;
/** Per-tick budget for reading pages; the next tick resumes where this one stopped. */
export const LEDGER_TICK_BUDGET_MS = 40_000;
export const LEDGER_LAG_ALERT_MS = 10 * MINUTE;
export const LEDGER_LAG_HARD_MS = 25 * MINUTE;

export interface KeyContext {
  readonly mandateId: string;
  readonly meter: UsageMeter;
}

/** Named arguments of `record_usage` (042/051). */
export interface UsageRecord {
  readonly p_source: "gateway";
  readonly p_meter: UsageMeter;
  readonly p_provider: string;
  readonly p_mandate_id: string | null;
  readonly p_model: string | null;
  readonly p_input_tokens: number;
  readonly p_output_tokens: number;
  readonly p_cached_tokens: number;
  readonly p_cost_eur: number;
  readonly p_latency_ms: number | null;
  readonly p_outcome: UsageOutcome;
  readonly p_external_id: string;
  readonly p_occurred_at: string;
}

export type MapResult = { readonly record: UsageRecord } | { readonly skip: string };

/**
 * Bifrost's refusal types (`error_details.type`, recorded from v2.4) → the ledger outcome. A
 * STOPPED key is not an attempt outside the mandate.
 *
 *   budget_exceeded      402  the key's € budget for the day (`1d`) or month (`1M`) is used up
 *                             → refused_budget (the spend rules' business, ordinary in the briefing)
 *   token_limited        429  over the key's tokens per minute            → refused_rate
 *   request_limited      429  over the key's requests per minute          → refused_rate
 *   rate_limited         429  any other rate limit                        → refused_rate
 *   model_blocked        403  "Model 'x' is not allowed for virtual key 'm'": the key is live but this
 *                             model is not on it                        → refused_mandate (scope)
 *   provider_blocked     403  a provider the key does not list            → refused_mandate (scope)
 *   virtual_key_required 401  no key at all: no key id, so no mandate; the row is counted as
 *                             unattributed and never reaches record_usage → refused_mandate
 *   access_not_found     401  "The provided credential does not exist or has been revoked": a key
 *                             Bifrost does not know — deleted with its mandate, but just as well a
 *                             probe, a stolen or a garbage key. Not provably a stopped key of ours,
 *                             so it stays a suspicious attempt          → refused_mandate (scope)
 *   access_blocked       403  "virtual key is inactive" (paused: by the owner, the sentinel or "Parar tudo",
 *                             which the reconciler turns into `is_active: false`) or "virtual key has
 *                             expired" (past the mandate's expiry): a KNOWN key that is stopped
 *                                                                       → refused_paused
 *
 * refused_paused = "chamadas depois de pausa": the caller has not noticed the stop yet. The briefing
 * counts them as `after_pause`; the out-of-mandate rule never does (src/lib/sentinel/refusals.ts).
 * Only `access_blocked` gets it: a refusal that cannot show the
 * key is ours and merely stopped keeps feeding the out-of-mandate / suspicious-attempt counting.
 */
const REFUSAL: Record<string, UsageOutcome> = {
  budget_exceeded: "refused_budget",
  token_limited: "refused_rate",
  request_limited: "refused_rate",
  rate_limited: "refused_rate",
  model_blocked: "refused_mandate",
  provider_blocked: "refused_mandate",
  virtual_key_required: "refused_mandate",
  access_not_found: "refused_mandate",
  access_blocked: "refused_paused",
};

/**
 * Bifrost's `content_summary` wording of each refusal, for list rows without a type (the
 * list view omits `error_details`). Checked in this order: a scope refusal is never read as a stop.
 */
const REFUSAL_TEXT: readonly [RegExp, UsageOutcome][] = [
  [/budget exceeded/i, "refused_budget"],
  [/token limit exceeded|request limit exceeded|rate limit/i, "refused_rate"],
  [
    /is not allowed for virtual key|virtual key (is )?required|provider .* not allowed|does not exist or has been revoked/i,
    "refused_mandate",
  ],
  [/virtual key is inactive|virtual key has expired/i, "refused_paused"],
];

export function classifyOutcome(row: BifrostLogRow): UsageOutcome {
  if (row.status === "success") return "ok";
  if (row.errorType && REFUSAL[row.errorType]) return REFUSAL[row.errorType] as UsageOutcome;
  for (const [pattern, outcome] of REFUSAL_TEXT) {
    if (row.summary && pattern.test(row.summary)) return outcome;
  }
  return "error";
}

/** A row whose call has ended: success with usage set, or an error. Anything else is in flight. */
export function isFinal(row: BifrostLogRow): boolean {
  if (row.status === "error") return true;
  if (row.status !== "success") return false;
  return row.promptTokens !== null || row.completionTokens !== null;
}

/** Bifrost writes nanoseconds; Postgres and Date both want at most milliseconds here. */
export function normaliseTimestamp(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.replace(/(\.\d{3})\d+/, "$1");
  const at = Date.parse(trimmed);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/** RFC 3339 with up to 9 fraction digits → nanoseconds since the epoch (exact ordering), or null. */
export function timestampNs(value: string | null): bigint | null {
  if (!value) return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(
    value,
  );
  if (!m) return null;
  const seconds = Date.parse(`${m[1]}${m[3]}`);
  if (!Number.isFinite(seconds)) return null;
  const fraction = BigInt((m[2] ?? "").padEnd(9, "0"));
  return BigInt(seconds) * 1_000_000n + fraction;
}

const okCount = (value: number | null): boolean =>
  value === null || (Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER);

export function mapLogRow(row: BifrostLogRow, context: KeyContext | null, now: Date): MapResult {
  if (row.id.length > 200) return { skip: "external_id_too_long" };
  const occurredAt = normaliseTimestamp(row.timestamp);
  if (!occurredAt) return { skip: "no_timestamp" };
  const age = now.getTime() - Date.parse(occurredAt);
  if (age > LEDGER_MAX_AGE_MS) return { skip: "too_old" };
  if (age < -5 * MINUTE) return { skip: "in_the_future" };

  let outcome = classifyOutcome(row);
  const meter: UsageMeter = context?.meter ?? "api";

  // Numbers: anything that is not a finite, non-negative value makes the row an error row.
  const countsOk =
    okCount(row.promptTokens) && okCount(row.cachedReadTokens) && okCount(row.completionTokens);
  const costOk =
    row.cost === null ||
    (Number.isFinite(row.cost) && row.cost >= 0 && row.cost <= LEDGER_MAX_CALL_EUR);
  if (!countsOk || !costOk) outcome = "error";

  const prompt = countsOk ? Math.floor(row.promptTokens ?? 0) : 0;
  const cached = countsOk ? Math.min(prompt, Math.floor(row.cachedReadTokens ?? 0)) : 0;
  const output = countsOk ? Math.floor(row.completionTokens ?? 0) : 0;
  const cost = meter === "subscription" || !costOk ? 0 : (row.cost ?? 0);
  const latency =
    row.latencyMs !== null && Number.isFinite(row.latencyMs) && row.latencyMs >= 0
      ? Math.min(2_147_483_647, Math.round(row.latencyMs))
      : null;

  const provider = row.provider?.toLowerCase() ?? "";
  return {
    record: {
      p_source: "gateway",
      p_meter: meter,
      p_provider: PROVIDER_RE.test(provider) ? provider : "unknown",
      p_mandate_id: context && UUID_RE.test(context.mandateId) ? context.mandateId : null,
      p_model: row.model && MODEL_ID_RE.test(row.model) ? row.model : null,
      // Bifrost's prompt_tokens include the cached ones.
      p_input_tokens: prompt - cached,
      p_output_tokens: output,
      p_cached_tokens: cached,
      p_cost_eur: cost,
      p_latency_ms: latency,
      p_outcome: outcome,
      p_external_id: row.id,
      p_occurred_at: occurredAt,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* one tick                                                                   */
/* -------------------------------------------------------------------------- */

export interface LedgerDeps {
  readonly admin: BifrostAdmin;
  /** gateway_key_context(key id), or null for an unknown key. */
  readonly keyContext: (keyId: string) => Promise<KeyContext | null>;
  /** record_usage(...); resolves {duplicate} or rejects (the database refused the row). */
  readonly recordUsage: (record: UsageRecord) => Promise<{ duplicate: boolean }>;
  readonly now: () => Date;
  readonly log: (event: string, fields: Record<string, unknown>) => void;
  /** Per-tick page-reading budget (default 40 s); tests shorten it. */
  readonly budgetMs?: number;
  /**
   * Ids this process already recorded (or counted as unattributed), so re-reading the 20-minute
   * overlap costs no database round trip per row. Pruned to the current window.
   */
  readonly memory?: Map<string, bigint>;
}

/** A pass in progress: where the next page starts, and the oldest in-flight row seen so far. */
export interface LedgerPass {
  /** Raw Bifrost timestamp of the last row read (keyset position). */
  readonly afterTs: string;
  /** Ids already read at exactly `afterTs` (ties). */
  readonly afterIds: readonly string[];
  /** Normalised ISO time of the oldest non-final row of this pass; the cursor stops there. */
  readonly hold: string | null;
}

export interface LedgerState {
  /** ISO time before which every final row has been recorded. Never moves backwards. */
  readonly cursor: string | null;
  /** Last time the gateway answered. */
  readonly gatewayOkAt: string | null;
  /** Null between passes. */
  readonly pass: LedgerPass | null;
}

export interface PullResult {
  readonly state: LedgerState;
  readonly fetched: number;
  readonly recorded: number;
  readonly duplicates: number;
  readonly rejected: number;
  readonly skipped: number;
  readonly inFlight: number;
  readonly unattributed: number;
  readonly unattributedEur: number;
  /** Rows older than the keyset position in a page (processed anyway; should stay 0). */
  readonly outOfOrder: number;
  /** Checks that could not run this tick (e.g. logs_dropped): ok:false, and the sentinel alerts. */
  readonly checkFailures: readonly string[];
  readonly drained: boolean;
  readonly lagMinutes: number;
  readonly lagging: boolean;
  readonly gateway:
    "ok" | "unreachable" | "timeout" | "auth_failed" | "http_error" | "bad_response";
  readonly logsDropped: number | null;
}

const isoMax = (a: string | null, b: string | null): string | null => {
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
};
const isoMin = (a: string | null, b: string | null): string | null => {
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(a) <= Date.parse(b) ? a : b;
};

/** Where a new pass starts: 20 min before the cursor (7 days on a first run), at most 34 days back. */
export function passStart(state: LedgerState, now: Date): Date {
  const floor = now.getTime() - LEDGER_MAX_AGE_MS;
  const cursor = state.cursor ? Date.parse(state.cursor) : Number.NaN;
  const from = Number.isFinite(cursor)
    ? cursor - LEDGER_OVERLAP_MS
    : now.getTime() - LEDGER_BACKFILL_MS;
  return new Date(Math.max(floor, Math.min(from, now.getTime() - LEDGER_LAG_MS)));
}

export async function pullOnce(deps: LedgerDeps, state: LedgerState): Promise<PullResult> {
  const now = deps.now();
  const budget = deps.budgetMs ?? LEDGER_TICK_BUDGET_MS;
  const end = new Date(now.getTime() - LEDGER_LAG_MS);
  const contexts = new Map<string, KeyContext | null>();
  const memory = deps.memory ?? new Map<string, bigint>();
  const startNs = BigInt(passStart(state, now).getTime()) * 1_000_000n;
  for (const [id, ts] of memory) if (ts < startNs - 5n * 60_000_000_000n) memory.delete(id);

  let afterTs = state.pass?.afterTs ?? null;
  let afterNs = timestampNs(afterTs);
  let afterIds = new Set(state.pass?.afterIds ?? []);
  let hold = state.pass?.hold ?? null;
  let start = afterTs ?? passStart(state, now).toISOString();

  let fetched = 0;
  let recorded = 0;
  let duplicates = 0;
  let rejected = 0;
  let skipped = 0;
  let inFlight = 0;
  let unattributed = 0;
  let unattributedEur = 0;
  let drained = false;
  let tieOffset = 0;
  let outOfOrder = 0;

  try {
    while (deps.now().getTime() - now.getTime() < budget) {
      const { rows } = await deps.admin.listLogs({
        start,
        end: end.toISOString(),
        offset: tieOffset,
        limit: LEDGER_PAGE,
      });
      fetched += rows.length;
      let fresh = 0;
      for (const row of rows) {
        const ns = timestampNs(row.timestamp);
        if (ns === null) {
          skipped += 1;
          continue;
        }
        // Keyset: rows at the last key's instant that were read already are skipped. A row OLDER
        // than the key (out of order: Bifrost is asked for ascending order, so this should not
        // happen) is not dropped: it is processed (memory and record_usage dedupe it) and counted.
        if (afterNs !== null && ns === afterNs && afterIds.has(row.id)) continue;
        if (afterNs !== null && ns < afterNs) outOfOrder += 1;
        fresh += 1;
        if (afterNs === null || ns > afterNs) {
          afterNs = ns;
          afterTs = row.timestamp;
          afterIds = new Set();
        }
        afterIds.add(row.id);

        const startedIso = normaliseTimestamp(row.timestamp);
        const old =
          startedIso !== null && now.getTime() - Date.parse(startedIso) > LEDGER_NONFINAL_GIVEUP_MS;
        if (!isFinal(row) && !old) {
          inFlight += 1;
          hold = isoMin(hold, startedIso);
          continue;
        }
        if (memory.has(row.id)) {
          duplicates += 1;
          continue;
        }

        let context: KeyContext | null = null;
        if (row.virtualKeyId) {
          if (!contexts.has(row.virtualKeyId)) {
            contexts.set(row.virtualKeyId, await deps.keyContext(row.virtualKeyId));
          }
          context = contexts.get(row.virtualKeyId) ?? null;
        }
        const mapped = mapLogRow(row, context, now);
        if ("skip" in mapped) {
          skipped += 1;
          continue;
        }
        if (mapped.record.p_mandate_id === null) {
          // record_usage refuses a gateway row without its mandate: count it, never drop it quietly.
          unattributed += 1;
          unattributedEur += mapped.record.p_cost_eur;
          memory.set(row.id, ns);
          continue;
        }
        try {
          const result = await deps.recordUsage(mapped.record);
          if (result.duplicate) duplicates += 1;
          else recorded += 1;
          memory.set(row.id, ns);
        } catch (error) {
          rejected += 1;
          deps.log("ledger.row_rejected", {
            external_id: row.id.slice(0, 64),
            error: describeError(error, 120),
          });
        }
      }
      if (rows.length < LEDGER_PAGE) {
        drained = true;
        break;
      }
      // A full page: continue from the last key; a full page of ties needs an offset within them.
      if (fresh === 0) tieOffset += LEDGER_PAGE;
      else tieOffset = 0;
      start = afterTs ?? start;
    }
  } catch (error) {
    const kind = error instanceof BifrostError ? error.kind : "unreachable";
    deps.log("ledger.pull_failed", { gateway: kind });
    const lagMs = lagOf(state.cursor, now);
    return {
      state,
      fetched,
      recorded,
      duplicates,
      rejected,
      skipped,
      inFlight,
      unattributed,
      unattributedEur,
      outOfOrder,
      checkFailures: [],
      drained: false,
      lagMinutes: Math.round(lagMs / MINUTE),
      lagging: lagMs > LEDGER_LAG_ALERT_MS,
      gateway: kind,
      logsDropped: null,
    };
  }

  // The dropped-rows check must not be skipped silently: a failed read fails the heartbeat.
  let logsDropped: number | null = null;
  const checkFailures: string[] = [];
  try {
    logsDropped = await deps.admin.droppedLogs();
  } catch {
    logsDropped = null;
    checkFailures.push("logs_dropped");
  }

  // Drained: the cursor moves to the end of the window, or to the oldest call still in flight, and
  // never backwards. Not drained: the pass resumes at the same key next tick.
  const cursor = drained ? isoMax(state.cursor, isoMin(end.toISOString(), hold)) : state.cursor;
  const pass: LedgerPass | null = drained
    ? null
    : { afterTs: afterTs ?? start, afterIds: [...afterIds].slice(-200), hold };
  const lagMs = lagOf(cursor, now);
  return {
    state: { cursor, gatewayOkAt: now.toISOString(), pass },
    fetched,
    recorded,
    duplicates,
    rejected,
    skipped,
    inFlight,
    unattributed,
    unattributedEur: Math.round(unattributedEur * 1e8) / 1e8,
    outOfOrder,
    checkFailures,
    drained,
    lagMinutes: Math.round(lagMs / MINUTE),
    lagging: (!drained && lagMs > LEDGER_LAG_ALERT_MS) || lagMs > LEDGER_LAG_HARD_MS,
    gateway: "ok",
    logsDropped,
  };
}

function lagOf(cursor: string | null, now: Date): number {
  const at = cursor ? Date.parse(cursor) : Number.NaN;
  return Number.isFinite(at) ? Math.max(0, now.getTime() - at) : 0;
}

/** What the puller writes into its heartbeat (the sentinel's liveness and drift rules read it). */
export function ledgerHeartbeatDetail(result: PullResult): Record<string, unknown> {
  return {
    ok:
      result.gateway === "ok" &&
      !result.lagging &&
      result.rejected === 0 &&
      result.checkFailures.length === 0,
    gateway: result.gateway,
    gateway_ok_at: result.state.gatewayOkAt,
    cursor: result.state.cursor,
    // not "pass": the redactor drops keys that look like a password
    resume: result.state.pass,
    drained: result.drained,
    lagging: result.lagging,
    lag_minutes: result.lagMinutes,
    fetched: result.fetched,
    recorded: result.recorded,
    duplicates: result.duplicates,
    rejected: result.rejected,
    skipped: result.skipped,
    in_flight: result.inFlight,
    unattributed: result.unattributed,
    unattributed_eur: result.unattributedEur,
    out_of_order: result.outOfOrder,
    check_failures: result.checkFailures,
    logs_dropped: result.logsDropped,
  };
}

/** The state a heartbeat detail carries (or none, on a first run). */
export function ledgerStateFrom(detail: Readonly<Record<string, unknown>> | null): LedgerState {
  const iso = (value: unknown): string | null =>
    typeof value === "string" && Number.isFinite(Date.parse(value))
      ? new Date(value).toISOString()
      : null;
  const p = detail?.resume;
  let pass: LedgerPass | null = null;
  if (p !== null && typeof p === "object" && !Array.isArray(p)) {
    const raw = p as Record<string, unknown>;
    if (typeof raw.afterTs === "string" && timestampNs(raw.afterTs) !== null) {
      pass = {
        afterTs: raw.afterTs,
        afterIds: Array.isArray(raw.afterIds)
          ? raw.afterIds.filter((id): id is string => typeof id === "string").slice(0, 200)
          : [],
        hold: iso(raw.hold),
      };
    }
  }
  return { cursor: iso(detail?.cursor), gatewayOkAt: iso(detail?.gateway_ok_at), pass };
}
