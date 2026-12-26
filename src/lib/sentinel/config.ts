/**
 * Every threshold the sentinel uses, with the ADR-0021 D4/D5 defaults.
 *
 * The worker reads an optional JSON file (`SENTINEL_CONFIG_FILE`) and merges it over these
 * defaults, field by field, so a config only names what it changes. Values are validated: a typo
 * must not silently switch a rule off, so an unknown or malformed field refuses to start the worker.
 *
 * Two things are not configurable on purpose:
 *   - `mac_sessions` is always exempt from automatic pauses (the owner's own sessions; ADR-0021 D4
 *     "never touches the owner's own sessions"). A config can add exempt roles, never remove that one;
 *   - the sentinel never un-pauses anything (it has no path to `active` in the database either).
 */
import { z } from "zod";

import type { MandateRole } from "@/lib/contracts/mandate";

/** The owner's own Claude Code sessions: recorded, never paused by a rule (only by his kill switch). */
export const ALWAYS_EXEMPT_ROLES: readonly MandateRole[] = ["mac_sessions"];

export interface SpendThresholds {
  /** % of a budget that goes into the digest. */
  readonly digestPct: number;
  /** % that is recorded as an `alert` (shown first in the briefing; not an immediate push, D5). */
  readonly alertPct: number;
  /** % at which the mandate is paused (the gateway refuses at 100 % on its own as well). */
  readonly pausePct: number;
}

export interface SentinelConfig {
  readonly spend: SpendThresholds;
  readonly caps: {
    /** Monthly € cap over every provider (api meter). `null` = not set yet (the owner sets it, D2b). */
    readonly monthTotalEur: number | null;
    /** Monthly € cap per provider id (`deepseek`, `openrouter`, `gemini`, …). */
    readonly monthByProviderEur: Readonly<Record<string, number>>;
    /** Days after the first € spent during which the caps only warn (D2b: two weeks). */
    readonly softDays: number;
    readonly thresholds: SpendThresholds;
  };
  readonly subscription: {
    /** Pause automated subscription mandates when the 5-hour window is above this %. */
    readonly fiveHourPct: number;
    /** … or the 7-day window is above this %. */
    readonly sevenDayPct: number;
    /** A sample older than this is not acted on (no fresh data, no decision). */
    readonly maxSampleAgeMinutes: number;
    /** Roles never paused by a rule, in addition to `mac_sessions`. */
    readonly exemptRoles: readonly MandateRole[];
  };
  readonly runaway: {
    /** Same task worked by one mandate more than this many times in an hour. */
    readonly taskWorkPerHour: number;
    /** `audit_log.action` values that count as working a task (resource `task:<id>`). */
    readonly taskWorkActions: readonly string[];
    /** Tokens in the last minute above this × the agent's own 7-day median per active minute. */
    readonly tokensFactor: number;
    /** Below this many active minutes in 7 days there is no "normal" to compare with. */
    readonly tokensMinSampleMinutes: number;
    /** A minute under this many tokens is never a runaway, whatever the median. */
    readonly tokensFloorPerMinute: number;
    /** With too little history for a median: a minute above this is a runaway on its own. */
    readonly tokensCeilingPerMinute: number;
    /** More than this many tasks created by one mandate in `taskFloodWindowMinutes`. */
    readonly tasksCreatedMax: number;
    readonly taskFloodWindowMinutes: number;
    readonly taskCreateActions: readonly string[];
  };
  readonly outOfMandate: {
    /** Refusals (torrelume audit + gateway `refused_mandate`) for one mandate that trigger a pause. */
    readonly refusals: number;
    readonly windowMinutes: number;
    /**
     * Scope refusals for one mandate in one day of the owner's that also pause it (slow probing). A count
     * of attempts, not a budget: it stays on the owner's day, while the € budgets run on UTC days.
     */
    readonly dailyRefusals: number;
  };
  readonly unpriced: { readonly lookbackMinutes: number };
  readonly liveness: {
    /** A heartbeat older than this is a service down (D5 reason 4). */
    readonly staleMinutes: number;
    /** Services whose heartbeat the sentinel expects (its own is checked from the agent host). */
    readonly services: readonly ("ledger_puller" | "reconciler")[];
    /** The ledger puller's cursor this far behind now, with a backlog, is a lagging ledger. */
    readonly ledgerLagMinutes: number;
    /**
     * Start-up grace: for this many minutes after the sentinel's own process
     * starts, a service it has **never** seen (no heartbeat row; for the gateway, no answer ever
     * reported) is not yet reported, so a fresh install does not open with a critical "never sent
     * a heartbeat" before the reconciler's first beat. A service that beat once and went silent is
     * reported at once, grace or not. 0 = no grace.
     */
    readonly startupGraceMinutes: number;
  };
  readonly expiry: { readonly withinDays: number };
  readonly hardening: {
    /** How often the catalogue checks run. */
    readonly intervalMinutes: number;
    /**
     * Roles that must reach nothing of pg_net: no USAGE on schema `net`, no EXECUTE on any of its
     * functions, nothing on its tables or sequences (same list as torrelume_guard.check_hardening()).
     */
    readonly netForbiddenRoles: readonly string[];
    /** Owner of audit_log, its sequence, both trigger functions and its two enum types. */
    readonly auditOwner: string;
    /** sha256 (hex) of each audit_log trigger function's body as committed (see hardening.test.ts). */
    readonly auditFnSha256: Readonly<Record<string, string>>;
    /**
     * audit_log's ACL without the owner, as `grantee=PRIVILEGE` (aclexplode), sorted: exactly the
     * `v_want` of torrelume_guard.check_hardening() in supabase/hardening/harden-supabase-admin.sql
     * (hardening.test.ts reads it from there). Null = not checked.
     */
    readonly auditAcl: readonly string[] | null;
  };
  readonly alerts: {
    /** D5: at most this many immediate messages per day of the owner's (a message cap, not a budget). */
    readonly maxPerDay: number;
    /** A critical event older than this is left to the briefing instead of being pushed. */
    readonly maxAgeHours: number;
    /** Wait until the newest pending event is this old, so a burst goes out as one message. */
    readonly groupWindowSeconds: number;
    /** At most this many events are listed in one message ("+N more" after). */
    readonly maxListed: number;
    /**
     * This many bad ticks in a row (snapshot, rules, recording or delivery failing) and the worker
     * sends "sentinel degraded" straight through its channels, outside the event pipeline.
     */
    readonly degradedAfterBadTicks: number;
    /** … and repeats it this often while the sentinel stays degraded. */
    readonly degradedRepeatMinutes: number;
  };
}

/**
 * Body hashes (sha256 of `pg_proc.prosrc`) of audit_log's two trigger functions as committed in
 * `supabase/migrations/20261111000038_audit_log.sql`. Written by `node scripts/sentinel-pins.mjs`
 * after any change to those bodies, and checked against the migrations by `hardening.test.ts`; the
 * integration run checks them against a real, hardened database.
 */
export const AUDIT_FN_SHA256: Readonly<Record<string, string>> = {
  "public.audit_log_refuse_change()":
    "5d242b27ad1d40cdc71a41bd6cf6899b66c6e77a2dfd75ee7d33b627d9bf5337",
  "public.audit_log_guard_insert()":
    "1084369c0dd34696368970dec970f7772e1e9dd392c5bae3ea7d2704e2b19b79",
};

/**
 * audit_log's ACL after `supabase/hardening/harden-supabase-admin.sql`, owner excluded, as
 * torrelume_guard.check_hardening() compares it (`v_want`). `hardening.test.ts` reads `v_want` out of
 * the script, so the two cannot drift apart.
 */
export const AUDIT_ACL_EXPECTED: readonly string[] = [
  "authenticated=SELECT",
  "torrelume_sentinel=SELECT",
  "postgres=INSERT",
  "postgres=SELECT",
  "service_role=SELECT",
];

const THRESHOLDS: SpendThresholds = { digestPct: 50, alertPct: 80, pausePct: 100 };

export const DEFAULT_SENTINEL_CONFIG: SentinelConfig = {
  spend: THRESHOLDS,
  caps: { monthTotalEur: null, monthByProviderEur: {}, softDays: 14, thresholds: THRESHOLDS },
  subscription: { fiveHourPct: 70, sevenDayPct: 80, maxSampleAgeMinutes: 360, exemptRoles: [] },
  runaway: {
    taskWorkPerHour: 5,
    // The MCP tools' audit actions (supabase/migrations/20261112000046): writes on one task,
    // resource task:<id>.
    taskWorkActions: ["task.update", "task.comment"],
    tokensFactor: 5,
    tokensMinSampleMinutes: 30,
    tokensFloorPerMinute: 2_000,
    tokensCeilingPerMinute: 200_000,
    tasksCreatedMax: 20,
    taskFloodWindowMinutes: 10,
    taskCreateActions: ["task.create"],
  },
  outOfMandate: { refusals: 3, windowMinutes: 10, dailyRefusals: 10 },
  unpriced: { lookbackMinutes: 15 },
  liveness: {
    staleMinutes: 15,
    services: ["ledger_puller", "reconciler"],
    ledgerLagMinutes: 10,
    startupGraceMinutes: 30,
  },
  expiry: { withinDays: 7 },
  hardening: {
    intervalMinutes: 10,
    netForbiddenRoles: [
      "public",
      "anon",
      "authenticated",
      "service_role",
      "torrelume_sentinel",
      "torrelume_gateway",
    ],
    auditOwner: "supabase_admin",
    auditFnSha256: AUDIT_FN_SHA256,
    auditAcl: AUDIT_ACL_EXPECTED,
  },
  alerts: {
    maxPerDay: 6,
    maxAgeHours: 24,
    groupWindowSeconds: 45,
    maxListed: 10,
    degradedAfterBadTicks: 5,
    degradedRepeatMinutes: 60,
  },
};

/* -------------------------------------------------------------------------- */
/* parsing                                                                    */
/* -------------------------------------------------------------------------- */

const pct = z.number().min(0).max(1000);
const positiveInt = z.number().int().min(1).max(100_000);
const eur = z.number().min(0).max(1_000_000);
const auditAction = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/);
const roleName = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/);
const mandateRole = z.enum([
  "builder",
  "reviewer",
  "checker",
  "coordinator",
  "mac_sessions",
  "ci_claude",
]);

const thresholdsSchema = z
  .object({ digestPct: pct, alertPct: pct, pausePct: pct })
  .partial()
  .strict();

const overridesSchema = z
  .object({
    spend: thresholdsSchema,
    caps: z
      .object({
        monthTotalEur: eur.nullable(),
        monthByProviderEur: z.record(z.string().regex(/^[a-z][a-z0-9_-]{1,39}$/), eur),
        softDays: z.number().int().min(0).max(366),
        thresholds: thresholdsSchema,
      })
      .partial()
      .strict(),
    subscription: z
      .object({
        fiveHourPct: pct,
        sevenDayPct: pct,
        maxSampleAgeMinutes: positiveInt,
        exemptRoles: z.array(mandateRole),
      })
      .partial()
      .strict(),
    runaway: z
      .object({
        taskWorkPerHour: positiveInt,
        taskWorkActions: z.array(auditAction).min(1),
        tokensFactor: z.number().min(1).max(1000),
        tokensMinSampleMinutes: positiveInt,
        tokensFloorPerMinute: z.number().int().min(0).max(100_000_000),
        tokensCeilingPerMinute: z.number().int().min(1).max(100_000_000),
        tasksCreatedMax: positiveInt,
        taskFloodWindowMinutes: positiveInt,
        taskCreateActions: z.array(auditAction).min(1),
      })
      .partial()
      .strict(),
    outOfMandate: z
      .object({ refusals: positiveInt, windowMinutes: positiveInt, dailyRefusals: positiveInt })
      .partial()
      .strict(),
    unpriced: z.object({ lookbackMinutes: positiveInt }).partial().strict(),
    liveness: z
      .object({
        staleMinutes: positiveInt,
        services: z.array(z.enum(["ledger_puller", "reconciler"])),
        ledgerLagMinutes: positiveInt,
        startupGraceMinutes: z.number().int().min(0).max(1440),
      })
      .partial()
      .strict(),
    expiry: z
      .object({ withinDays: z.number().int().min(0).max(366) })
      .partial()
      .strict(),
    hardening: z
      .object({
        intervalMinutes: positiveInt,
        netForbiddenRoles: z.array(roleName).min(1),
        auditOwner: roleName,
        auditFnSha256: z.record(z.string().max(120), z.string().regex(/^[0-9a-f]{64}$/)),
        auditAcl: z.array(z.string().min(3).max(200)).nullable(),
      })
      .partial()
      .strict(),
    alerts: z
      .object({
        maxPerDay: z.number().int().min(0).max(100),
        maxAgeHours: positiveInt,
        groupWindowSeconds: z.number().int().min(0).max(3600),
        maxListed: positiveInt,
        degradedAfterBadTicks: positiveInt,
        degradedRepeatMinutes: positiveInt,
      })
      .partial()
      .strict(),
  })
  .partial()
  .strict();

export type SentinelConfigOverrides = z.input<typeof overridesSchema>;

function checkOrder(t: SpendThresholds, where: string): void {
  if (!(t.digestPct <= t.alertPct && t.alertPct <= t.pausePct)) {
    throw new Error(`sentinel config: ${where} must have digestPct ≤ alertPct ≤ pausePct`);
  }
}

/**
 * Defaults merged with `raw` (already JSON-parsed), validated. Throws a readable error on any
 * unknown field or bad value, never returns a half-applied config.
 */
export function parseSentinelConfig(raw: unknown = {}): SentinelConfig {
  const parsed = overridesSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const path = first?.path.join(".") || "(root)";
    throw new Error(`sentinel config: ${path}: ${first?.message ?? "invalid"}`);
  }
  const o = parsed.data;
  const d = DEFAULT_SENTINEL_CONFIG;

  const config: SentinelConfig = {
    spend: { ...d.spend, ...o.spend },
    caps: {
      ...d.caps,
      ...o.caps,
      monthByProviderEur: { ...d.caps.monthByProviderEur, ...o.caps?.monthByProviderEur },
      thresholds: { ...d.caps.thresholds, ...o.caps?.thresholds },
    },
    subscription: { ...d.subscription, ...o.subscription },
    runaway: { ...d.runaway, ...o.runaway },
    outOfMandate: { ...d.outOfMandate, ...o.outOfMandate },
    unpriced: { ...d.unpriced, ...o.unpriced },
    liveness: { ...d.liveness, ...o.liveness },
    expiry: { ...d.expiry, ...o.expiry },
    hardening: { ...d.hardening, ...o.hardening },
    alerts: { ...d.alerts, ...o.alerts },
  };
  checkOrder(config.spend, "spend");
  checkOrder(config.caps.thresholds, "caps.thresholds");
  return config;
}

/** Roles no rule may pause: `mac_sessions` always, plus whatever the config adds. */
export function exemptRoles(config: SentinelConfig): ReadonlySet<string> {
  return new Set<string>([...ALWAYS_EXEMPT_ROLES, ...config.subscription.exemptRoles]);
}

/**
 * Events that interrupt the owner even when the day's 6 messages are used up: the
 * kill switch, leaked secrets, security and hardening findings, and the sentinel itself degraded.
 */
export function isCapExempt(rule: string): boolean {
  return (
    rule === "kill_switch" ||
    rule === "sentinel.degraded" ||
    // A key that is not Atlas's asked for mail (a leaked key?); once per key per day.
    rule === "mail.non_atlas_key" ||
    rule.startsWith("secret.") ||
    rule.startsWith("security.") ||
    rule.startsWith("hardening.")
  );
}
