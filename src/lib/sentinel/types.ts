/**
 * What the sentinel sees in one tick (a `Snapshot`, read as `torrelume_sentinel`) and what
 * its rules conclude (`Finding`s). The rules are pure functions from one to the other
 * (`rules.ts`); the store (`pg-store.ts`) fills the snapshot and records the findings.
 */
import type { MandateRole, MandateStatus, UsageMeter } from "@/lib/contracts/mandate";
import type { SentinelSeverity } from "@/lib/contracts/ledger";

export interface MandateSnap {
  readonly id: string;
  readonly agentId: string;
  readonly role: MandateRole | null;
  readonly meter: UsageMeter;
  readonly status: MandateStatus;
  readonly pausedReason: string | null;
  /** Last status change; null when the mandate never changed status. */
  readonly statusChangedAt: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly eurPerDay: number | null;
  readonly eurPerMonth: number | null;
}

/**
 * € on the api meter for one mandate, this **UTC** day and month (the
 * gateway's calendar-aligned budgets reset at 00:00 UTC, so the sentinel's budget windows do too).
 */
export interface MandateSpend {
  readonly mandateId: string;
  readonly dayEur: number;
  readonly monthEur: number;
}

export interface ProviderSpend {
  readonly provider: string;
  readonly monthEur: number;
  /** Mandates that spent on this provider this month (the ones a provider cap pauses). */
  readonly mandateIds: readonly string[];
}

/** The latest Claude plan window sample (account-wide: every session shares the plan). */
export interface SubscriptionSample {
  readonly occurredAt: string;
  readonly fiveHourPct: number | null;
  readonly sevenDayPct: number | null;
  /** When the sampled window resets; on claude_statusline rows, the five-hour one. */
  readonly resetsAt: string | null;
  /** 060 — the seven-day window's reset, null on rows that do not carry it. */
  readonly sevenDayResetsAt: string | null;
}

export interface RefusalCount {
  readonly mandateId: string;
  /** Refused torrelume calls in the window whose reason is a scope refusal (refusals.ts). */
  readonly audit: number;
  /** Gateway calls refused as out of mandate (usage_ledger.outcome = refused_mandate). */
  readonly gateway: number;
  /**
   * Scope refusals (torrelume + gateway) since the start of the owner's day, by when they were recorded.
   * Not a budget: the owner's day (only the € budget windows are UTC).
   */
  readonly daily?: number;
}

export interface TaskWork {
  readonly mandateId: string;
  /** `task:<uuid>` */
  readonly resource: string;
  readonly count: number;
}

export interface TaskCreates {
  readonly mandateId: string;
  readonly count: number;
}

export interface AgentTokens {
  readonly agentId: string;
  /**
   * Input + output tokens in the agent's busiest minute of the last 10 (not just the last minute:
   * the ledger puller lands rows up to ~90 s late, so "now" is always under-counted).
   */
  readonly lastMinute: number;
  /** Median of the agent's per-minute totals over the 7 days before that, active minutes only. */
  readonly median7d: number | null;
  readonly sampleMinutes: number;
  /** The busiest minute itself (ISO): the burst's identity, so one burst is one finding. */
  readonly peakMinute?: string | null;
  /** Mandates that used tokens in those 10 minutes. */
  readonly mandateIds: readonly string[];
}

/** api-meter rows with tokens but €0 (a model missing from the € price sheet, or an unknown cost). */
export interface UnpricedUse {
  readonly mandateId: string | null;
  readonly provider: string;
  readonly model: string | null;
  readonly rows: number;
  readonly tokens: number;
}

export interface Heartbeat {
  readonly service: string;
  readonly beatAt: string;
  readonly detail: Readonly<Record<string, unknown>>;
}

/**
 * The catalogue facts behind the hardening-drift rule (read every `hardening.intervalMinutes`),
 * the same ones torrelume_guard.check_hardening() verifies (supabase/hardening/harden-supabase-admin.sql).
 */
export interface HardeningState {
  /**
   * `select torrelume_guard.check_hardening()` run as the sentinel: the single
   * source of truth. `ok` only when it answered `ok…`; a raised error (drift), a permission or a
   * missing function is `ok: false` with the message, so a check that cannot run fails closed.
   */
  readonly guard: { readonly ok: boolean; readonly message: string | null };
  /** False when pg_net is not installed (nothing to check). */
  readonly netPresent: boolean;
  /**
   * Roles of `hardening.netForbiddenRoles` that reach any of pg_net: USAGE on schema `net`,
   * EXECUTE on any function in it, or any privilege on its tables or sequences.
   */
  readonly netReachableBy: readonly string[];
  /** Owner of each audit_log object: table, sequence, both trigger functions, both enum types. */
  readonly auditOwners: Readonly<Record<string, string | null>>;
  /** sha256 of each audit_log trigger function body (null = function missing). */
  readonly auditFnSha256: Readonly<Record<string, string | null>>;
  /** audit_log's ACL without the owner, `grantee=PRIVILEGE`, sorted; null when the table is missing. */
  readonly auditAcl: readonly string[] | null;
  /** Roles (of the forbidden list) holding a column-level INSERT/UPDATE on audit_log. */
  readonly auditColumnWriters: readonly string[];
  /** pg_trigger.tgenabled of audit_log_append_only and audit_log_guard_insert ('A' = always). */
  readonly auditTriggers: Readonly<Record<string, string | null>>;
  /** The two event triggers guarding audit_log: enabled flag and owner, null when missing. */
  readonly eventTriggers: Readonly<Record<string, { enabled: string; owner: string } | null>>;
}

/**
 * ADR-0026 D6, A1, A3 — mail calls refused because the key is not Atlas's mail key
 * (`audit_log` rows `mail.*`, reason `not_mail_key`), per key, since the start of the owner's day or the
 * last 15 minutes, whichever is earlier. Repeats within a minute are folded by the database (A3), so
 * `count` is the rows written, not every attempt.
 */
export interface MailRefusal {
  /** `api_keys.key_prefix` (`gsk_…`, not a secret, but redacted in what the sentinel writes). */
  readonly keyPrefix: string | null;
  readonly agentId: string | null;
  readonly count: number;
  /** The newest refused row (ISO): its day keys the finding. */
  readonly lastAt: string;
}

export interface Snapshot {
  readonly now: Date;
  /** Every active or paused mandate. */
  readonly mandates: readonly MandateSnap[];
  readonly spend: readonly MandateSpend[];
  readonly providerSpend: readonly ProviderSpend[];
  readonly totalMonthEur: number;
  /** First api-meter row with € > 0 ever: starts the caps' soft period. */
  readonly firstApiUseAt: string | null;
  readonly subscription: SubscriptionSample | null;
  readonly refusals: readonly RefusalCount[];
  readonly taskWork: readonly TaskWork[];
  readonly taskCreates: readonly TaskCreates[];
  readonly tokens: readonly AgentTokens[];
  readonly unpriced: readonly UnpricedUse[];
  readonly heartbeats: readonly Heartbeat[];
  /** Refused mail calls from keys that are not Atlas's mail key. Absent = not read. */
  readonly mailRefusals?: readonly MailRefusal[];
  /** Null when this tick did not run the catalogue checks (or they failed: see partErrors). */
  readonly hardening: HardeningState | null;
  /**
   * Parts of the snapshot whose query failed this tick (each part is read on its own, so one
   * failure blinds only the rules that need that part). Recorded as `sentinel.part_failed` events.
   */
  readonly partErrors?: readonly { readonly part: string; readonly error: string }[];
}

/**
 * What a rule may know besides the snapshot: facts about the sentinel process itself, not the
 * database. Pure data, so the rules stay pure functions.
 */
export interface RuleContext {
  /**
   * When this sentinel process started; the liveness rule's
   * start-up grace counts from it. Null = no grace (tests, or a caller that does not know).
   */
  readonly startedAt: Date | null;
}

export interface PauseIntent {
  readonly mandateIds: readonly string[];
  /** `sentinel_pause_mandate` reason (≤ 500 chars, no secrets). */
  readonly reason: string;
  /** `paused_all` for a cap that pauses every automated mandate, else `paused_mandate`. */
  readonly action: "paused_mandate" | "paused_all";
}

export interface Finding {
  /** Dotted rule id, ≤ 64 chars (sentinel_events.rule). */
  readonly rule: string;
  readonly severity: SentinelSeverity;
  readonly mandateId: string | null;
  readonly agentId: string | null;
  /** In the instance's language, one line, no secrets: what the owner reads in the alert and the briefing. */
  readonly summary: string;
  readonly detail: Readonly<Record<string, unknown>>;
  /** Unique per finding (rule + subject + window): sentinel_events.detail.dedupe. */
  readonly dedupe: string;
  readonly pause: PauseIntent | null;
  /**
   * Hard caps: the pause is re-applied on every tick while the condition holds,
   * even when the event already exists. Only the event is deduped, never the pause.
   */
  readonly repeatPause?: boolean;
}

/** A critical event waiting to be pushed (D5), as the notifier reads it back. */
export interface PendingEvent {
  readonly id: number;
  readonly createdAt: string;
  readonly rule: string;
  readonly severity: SentinelSeverity;
  readonly mandateId: string | null;
  readonly actionTaken: string;
  readonly summary: string | null;
}
