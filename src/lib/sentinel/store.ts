/**
 * What the sentinel and the ledger puller need from the database, as interfaces, so the
 * tick logic is tested against an in-memory store and the SQL lives in one file (`pg-store.ts`).
 *
 * `Queryable` is the shape of node-postgres' `query` (the worker passes a `pg.Pool`), declared here
 * so nothing under `src/` depends on the `pg` package: only the worker that runs the sentinel
 * does.
 */
import type { SentinelConfig } from "./config";
import type { KeyContext, UsageRecord } from "./ledger";
import type { Finding, PendingEvent, Snapshot } from "./types";

export interface QueryResultLike<R> {
  readonly rows: R[];
  readonly rowCount: number | null;
}

export interface Queryable {
  query<R = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResultLike<R>>;
}

export interface SqlClient extends Queryable {
  /** BEGIN … COMMIT on one connection; ROLLBACK when `fn` throws (and re-throws). */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
}

export interface RecordOutcome {
  /** Null when an event with the same dedupe key already existed (the pauses were rolled back). */
  readonly eventId: number | null;
  /** Mandates this finding actually moved from active to paused. */
  readonly paused: readonly string[];
}

export interface SentinelStore {
  loadSnapshot(config: SentinelConfig, withHardening: boolean): Promise<Snapshot>;
  /** Which of these dedupe keys already have an event. */
  knownDedupe(keys: readonly string[]): Promise<Set<string>>;
  /** Pauses (if asked) and inserts the event, atomically. */
  record(finding: Finding): Promise<RecordOutcome>;
  /** sentinel_pause_mandate on each, without an event (hard caps re-pause every tick). */
  pauseOnly(mandateIds: readonly string[], reason: string): Promise<string[]>;
  /** Critical, un-notified, unresolved events of the last `maxAgeHours`, oldest first. */
  pendingCritical(maxAgeHours: number): Promise<PendingEvent[]>;
  /** Immediate messages already sent today (the owner's day that `now` falls in). */
  messagesSentToday(now: Date): Promise<number>;
  /** Stamps notified_at on each, in one transaction (so they share one timestamp). */
  markNotified(ids: readonly number[]): Promise<number>;
  /** Stamps the sentinel heartbeat and returns the previous detail. */
  heartbeat(detail: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export interface LedgerStore {
  keyContext(keyId: string): Promise<KeyContext | null>;
  recordUsage(record: UsageRecord): Promise<{ duplicate: boolean }>;
  /** Stamps the ledger_puller heartbeat and returns the previous detail. */
  heartbeat(detail: Record<string, unknown>): Promise<Record<string, unknown>>;
}
