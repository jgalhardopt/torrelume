/**
 * The sentinel's and the ledger puller's SQL, run over a direct Postgres connection as
 * `torrelume_sentinel` / `torrelume_gateway` (neither role is reachable through PostgREST).
 *
 * Every statement is parameterised. Every window is measured from one `now()` read at the start of
 * the snapshot, so all rules of a tick see the same instant. Numerics come back as float8 / int and
 * times as ISO strings, so nothing depends on node-postgres' type parsers.
 *
 * Two clocks: the € **budget** windows (a mandate's day and month, the
 * monthly caps) start at **UTC** midnight and the 1st of the UTC month, like the gateway's own
 * calendar-aligned budgets (Bifrost resets at 00:00 UTC) and `mandate_spend` (migration 087).
 * What is not a budget stays on the owner's day (`localDayStart`): the out-of-mandate daily refusal count
 * and the 6-messages-a-day alert cap.
 *
 * What the sentinel reads is exactly what its role is granted: mandates, usage_ledger, audit_log,
 * sentinel_events, service_heartbeats, plus the system catalogues for the hardening checks. What it
 * writes goes only through sentinel_pause_mandate, an INSERT into sentinel_events (dedupe key unique,
 * ON CONFLICT DO NOTHING), sentinel_mark_notified and sentinel_heartbeat.
 */
import type { SentinelConfig } from "./config";
import type { KeyContext, UsageRecord } from "./ledger";
import { describeError, redactDeep } from "./redact";
import { SCOPE_GATEWAY_OUTCOMES, SCOPE_REASONS } from "./refusals";
import { localDayStart } from "./time";
import type { LedgerStore, Queryable, RecordOutcome, SentinelStore, SqlClient } from "./store";
import type {
  AgentTokens,
  Finding,
  HardeningState,
  Heartbeat,
  MailRefusal,
  MandateSnap,
  MandateSpend,
  PendingEvent,
  ProviderSpend,
  RefusalCount,
  Snapshot,
  SubscriptionSample,
  TaskCreates,
  TaskWork,
  UnpricedUse,
} from "./types";

type Row = Record<string, unknown>;

const iso = (value: unknown): string | null => {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value !== "") {
    const at = Date.parse(value);
    return Number.isFinite(at) ? new Date(at).toISOString() : null;
  }
  return null;
};
const isoOr = (value: unknown, fallback: string): string => iso(value) ?? fallback;
const n = (value: unknown): number => {
  const x = typeof value === "number" ? value : Number(value);
  return Number.isFinite(x) ? x : 0;
};
const nOrNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : n(value);
const s = (value: unknown): string | null => (typeof value === "string" ? value : null);
const ids = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
const obj = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Detail size cap of sentinel_events / service_heartbeats (16 KB), with room for the envelope. */
const DETAIL_MAX_BYTES = 15_000;

export function boundedDetail(detail: Record<string, unknown>): Record<string, unknown> {
  const clean = redactDeep(detail) as Record<string, unknown>;
  if (Buffer.byteLength(JSON.stringify(clean), "utf8") <= DETAIL_MAX_BYTES) return clean;
  // Too big: keep the scalars, cut every array to 10 and mark it.
  const cut: Record<string, unknown> = { truncated: true };
  for (const [key, value] of Object.entries(clean)) {
    cut[key] = Array.isArray(value) ? value.slice(0, 10) : value;
  }
  return Buffer.byteLength(JSON.stringify(cut), "utf8") <= DETAIL_MAX_BYTES
    ? cut
    : { truncated: true };
}

/* -------------------------------------------------------------------------- */
/* the sentinel                                                               */
/* -------------------------------------------------------------------------- */

export function createPgSentinelStore(db: SqlClient): SentinelStore {
  return {
    async loadSnapshot(config, withHardening) {
      return loadSnapshot(db, config, withHardening);
    },

    async knownDedupe(keys) {
      if (keys.length === 0) return new Set();
      const { rows } = await db.query<{ k: string }>(
        `select detail ->> 'dedupe' as k from public.sentinel_events
          where detail ? 'dedupe' and detail ->> 'dedupe' = any($1::text[])`,
        [keys],
      );
      return new Set(rows.map((r) => r.k));
    },

    async record(finding) {
      return recordFinding(db, finding);
    },

    async pendingCritical(maxAgeHours) {
      const { rows } = await db.query<Row>(
        `select id::int as id, created_at, rule, severity::text as severity, subject_mandate_id,
                action_taken::text as action_taken, left(detail ->> 'summary', 300) as summary
           from public.sentinel_events
          where severity = 'critical' and notified_at is null and resolved_at is null
            and created_at >= now() - make_interval(hours => $1::int)
          order by created_at, id
          limit 50`,
        [maxAgeHours],
      );
      return rows.map((r): PendingEvent => ({
        id: n(r.id),
        createdAt: isoOr(r.created_at, new Date(0).toISOString()),
        rule: String(r.rule),
        severity: "critical",
        mandateId: s(r.subject_mandate_id),
        actionTaken: String(r.action_taken),
        summary: s(r.summary),
      }));
    },

    async messagesSentToday(now) {
      // Messages that used one of the day's slots: those that carried a non-exempt event
      // (config.ts isCapExempt; the same list in SQL). A message cap, not a budget: the owner's day.
      const { rows } = await db.query<{ c: number }>(
        `select count(distinct notified_at)::int as c from public.sentinel_events
          where notified_at >= $1::timestamptz
            and not (rule in ('kill_switch', 'sentinel.degraded', 'mail.non_atlas_key')
                     or rule like 'secret.%' or rule like 'security.%' or rule like 'hardening.%')`,
        [localDayStart(now).toISOString()],
      );
      return n(rows[0]?.c);
    },

    async pauseOnly(mandateIds, reason) {
      const paused: string[] = [];
      for (const mandateId of mandateIds) {
        const { rows } = await db.query<{ r: { changed?: boolean } }>(
          "select public.sentinel_pause_mandate($1::uuid, $2::text) as r",
          [mandateId, reason],
        );
        if (rows[0]?.r?.changed === true) paused.push(mandateId);
      }
      return paused;
    },

    async markNotified(eventIds) {
      if (eventIds.length === 0) return 0;
      return db.transaction(async (tx) => {
        let count = 0;
        for (const id of eventIds) {
          const { rows } = await tx.query<{ ok: boolean }>(
            "select public.sentinel_mark_notified($1::bigint) as ok",
            [id],
          );
          if (rows[0]?.ok === true) count += 1;
        }
        return count;
      });
    },

    async heartbeat(detail) {
      const { rows } = await db.query<{ prev: Record<string, unknown> | null }>(
        "select public.sentinel_heartbeat($1::jsonb) as prev",
        [JSON.stringify(boundedDetail(detail))],
      );
      return obj(rows[0]?.prev);
    },
  };
}

async function recordFinding(db: SqlClient, finding: Finding): Promise<RecordOutcome> {
  const rolledBack = Symbol("duplicate");
  try {
    return await db.transaction(async (tx) => {
      const paused: string[] = [];
      for (const mandateId of finding.pause?.mandateIds ?? []) {
        const { rows } = await tx.query<{ r: { changed?: boolean } }>(
          "select public.sentinel_pause_mandate($1::uuid, $2::text) as r",
          [mandateId, finding.pause?.reason ?? finding.rule],
        );
        if (rows[0]?.r?.changed === true) paused.push(mandateId);
      }
      const action = paused.length > 0 ? (finding.pause?.action ?? "paused_mandate") : "none";
      const detail = boundedDetail({
        ...finding.detail,
        summary: finding.summary,
        dedupe: finding.dedupe,
        ...(paused.length > 0 ? { paused } : {}),
      });
      const { rows } = await tx.query<{ id: number }>(
        `insert into public.sentinel_events
           (rule, severity, subject_mandate_id, subject_agent_id, detail, action_taken)
         values ($1, $2::public.sentinel_severity, $3::uuid, $4::uuid, $5::jsonb, $6::public.sentinel_action)
         on conflict ((detail ->> 'dedupe')) where detail ? 'dedupe' do nothing
         returning id::int as id`,
        [
          finding.rule,
          finding.severity,
          finding.mandateId,
          finding.agentId,
          JSON.stringify(detail),
          action,
        ],
      );
      const id = rows[0]?.id;
      // Somebody recorded this finding first: undo our pauses with the transaction.
      if (id === undefined) throw rolledBack;
      return { eventId: n(id), paused };
    });
  } catch (error) {
    if (error === rolledBack) return { eventId: null, paused: [] };
    throw error;
  }
}

/** One part of the snapshot: its query, or its error (never both, never a thrown snapshot). */
async function part<T>(
  errors: { part: string; error: string }[],
  name: string,
  fallback: T,
  load: () => Promise<T>,
): Promise<T> {
  try {
    return await load();
  } catch (error) {
    errors.push({ part: name, error: describeError(error, 160) });
    return fallback;
  }
}

async function loadSnapshot(
  db: Queryable,
  config: SentinelConfig,
  withHardening: boolean,
): Promise<Snapshot> {
  // The clock is the one part without which nothing else is meaningful: it may throw.
  // day_start / month_start: the budget windows, UTC (the gateway's). The owner's day (`ownerDayStart`)
  // is for the out-of-mandate daily count and the mail refusals only (not budgets).
  const { rows: clock } = await db.query<Row>(
    `select now() as now,
            date_trunc('day', now(), 'UTC') as day_start,
            date_trunc('month', now(), 'UTC') as month_start`,
  );
  const nowIso = isoOr(clock[0]?.now, new Date().toISOString());
  const dayStart = isoOr(clock[0]?.day_start, nowIso);
  const monthStart = isoOr(clock[0]?.month_start, nowIso);
  const ownerDayStart = localDayStart(new Date(nowIso)).toISOString();
  const r = config.runaway;
  const errors: { part: string; error: string }[] = [];
  const q = async (text: string, values?: readonly unknown[]) =>
    (await db.query<Row>(text, values)).rows;

  // Each part on its own: one failing query blinds only the rules that need it.
  const [
    mandates,
    spend,
    providers,
    first,
    sub,
    refusals,
    work,
    creates,
    tokens,
    unpriced,
    beats,
    mailRefusals,
    hardening,
  ] = await Promise.all([
    part(errors, "mandates", [] as MandateSnap[], async () =>
      (
        await q(
          `select id, agent_id, role::text as role, meter::text as meter, status::text as status, paused_reason,
                    status_changed_at, created_at, expires_at, eur_per_day::float8 as eur_per_day,
                    eur_per_month::float8 as eur_per_month
               from public.mandates where status in ('active', 'paused')`,
        )
      ).map((m): MandateSnap => ({
        id: String(m.id),
        agentId: String(m.agent_id),
        role: (s(m.role) as MandateSnap["role"]) ?? null,
        meter: s(m.meter) === "subscription" ? "subscription" : "api",
        status: String(m.status) as MandateSnap["status"],
        pausedReason: s(m.paused_reason),
        statusChangedAt: iso(m.status_changed_at),
        createdAt: isoOr(m.created_at, nowIso),
        expiresAt: isoOr(m.expires_at, nowIso),
        eurPerDay: nOrNull(m.eur_per_day),
        eurPerMonth: nOrNull(m.eur_per_month),
      })),
    ),
    part(errors, "spend", [] as MandateSpend[], async () =>
      (
        await q(
          `select mandate_id, coalesce(sum(cost_eur) filter (where occurred_at >= $2::timestamptz), 0)::float8 as day_eur,
                    sum(cost_eur)::float8 as month_eur
               from public.usage_ledger
              where meter = 'api' and mandate_id is not null and occurred_at >= $3::timestamptz
                and occurred_at <= $1::timestamptz
              group by mandate_id`,
          [nowIso, dayStart, monthStart],
        )
      ).map((x) => ({
        mandateId: String(x.mandate_id),
        dayEur: n(x.day_eur),
        monthEur: n(x.month_eur),
      })),
    ),
    part(errors, "provider_spend", [] as ProviderSpend[], async () =>
      (
        await q(
          `select provider, sum(cost_eur)::float8 as month_eur,
                    coalesce(array_agg(distinct mandate_id) filter (where mandate_id is not null), '{}') as mandate_ids
               from public.usage_ledger
              where meter = 'api' and occurred_at >= $2::timestamptz and occurred_at <= $1::timestamptz
              group by provider`,
          [nowIso, monthStart],
        )
      ).map((x) => ({
        provider: String(x.provider),
        monthEur: n(x.month_eur),
        mandateIds: ids(x.mandate_ids),
      })),
    ),
    part(errors, "first_use", null as string | null, async () =>
      iso(
        (
          await q(
            `select min(occurred_at) as first from public.usage_ledger where meter = 'api' and cost_eur > 0`,
          )
        )[0]?.first,
      ),
    ),
    part(errors, "subscription", null as SubscriptionSample | null, async () => {
      const row = (
        await q(
          // Only the owner's own Claude Code sessions are a sample source (mandates.role, the
          // template a mandate was made from). seven_day_resets_at (060) through to_jsonb:
          // also runs on a database without it.
          `select u.occurred_at, u.five_hour_pct::float8 as five_hour_pct, u.seven_day_pct::float8 as seven_day_pct,
                  u.resets_at, to_jsonb(u) ->> 'seven_day_resets_at' as seven_day_resets_at
               from public.usage_ledger u
               join public.mandates m on m.id = u.mandate_id and m.role = 'mac_sessions'
              where u.meter = 'subscription' and (u.five_hour_pct is not null or u.seven_day_pct is not null)
                and u.occurred_at <= $1::timestamptz
              order by u.occurred_at desc limit 1`,
          [nowIso],
        )
      )[0];
      return row
        ? {
            occurredAt: isoOr(row.occurred_at, nowIso),
            fiveHourPct: nOrNull(row.five_hour_pct),
            sevenDayPct: nOrNull(row.seven_day_pct),
            resetsAt: iso(row.resets_at),
            sevenDayResetsAt: iso(row.seven_day_resets_at),
          }
        : null;
    }),
    part(errors, "refusals", [] as RefusalCount[], async () =>
      // Scope refusals only (refusals.ts), and only since the mandate's current status began (what
      // was refused while it was paused, before a resume, never re-pauses it).
      // Gateway rows by recorded_at: the puller lands them late. `daily` counts from the start of
      // the owner's day: an attempt count, not a budget.
      (
        await q(
          `select x.mandate_id, sum(audit)::int as audit, sum(gw)::int as gateway, sum(daily)::int as daily from (
               select l.actor_mandate_id as mandate_id,
                      count(*) filter (where l.occurred_at >= $1::timestamptz - make_interval(mins => $2::int)) as audit,
                      0 as gw, count(*) as daily
                 from public.audit_log l
                 join public.mandates m on m.id = l.actor_mandate_id
                where l.outcome = 'refused' and l.reason = any($3::text[])
                  and l.occurred_at >= least($5::timestamptz, $1::timestamptz - make_interval(mins => $2::int))
                  and l.occurred_at >= coalesce(m.status_changed_at, '-infinity'::timestamptz)
                group by 1
               union all
               select u.mandate_id, 0,
                      count(*) filter (where u.recorded_at >= $1::timestamptz - make_interval(mins => $2::int)),
                      count(*) filter (where u.recorded_at >= $5::timestamptz)
                 from public.usage_ledger u
                 join public.mandates m on m.id = u.mandate_id
                where u.outcome::text = any($4::text[])
                  and u.recorded_at >= least($5::timestamptz, $1::timestamptz - make_interval(mins => $2::int))
                  and u.occurred_at >= coalesce(m.status_changed_at, '-infinity'::timestamptz)
                group by 1) x
             group by x.mandate_id`,
          [
            nowIso,
            config.outOfMandate.windowMinutes,
            [...SCOPE_REASONS],
            [...SCOPE_GATEWAY_OUTCOMES],
            ownerDayStart,
          ],
        )
      ).map((x) => ({
        mandateId: String(x.mandate_id),
        audit: n(x.audit),
        gateway: n(x.gateway),
        daily: n(x.daily),
      })),
    ),
    part(errors, "task_work", [] as TaskWork[], async () =>
      (
        await q(
          `select actor_mandate_id as mandate_id, resource, count(*)::int as count
               from public.audit_log
              where outcome = 'allowed' and actor_mandate_id is not null and action = any($2::text[])
                and resource like 'task:%' and occurred_at >= $1::timestamptz - interval '1 hour'
              group by 1, 2
             having count(*) > $3::int`,
          [nowIso, r.taskWorkActions, r.taskWorkPerHour],
        )
      ).map((x) => ({
        mandateId: String(x.mandate_id),
        resource: String(x.resource),
        count: n(x.count),
      })),
    ),
    part(errors, "task_creates", [] as TaskCreates[], async () =>
      (
        await q(
          `select actor_mandate_id as mandate_id, count(*)::int as count
               from public.audit_log
              where outcome = 'allowed' and actor_mandate_id is not null and action = any($2::text[])
                and occurred_at >= $1::timestamptz - make_interval(mins => $3::int)
              group by 1
             having count(*) > $4::int`,
          [nowIso, r.taskCreateActions, r.taskFloodWindowMinutes, r.tasksCreatedMax],
        )
      ).map((x) => ({ mandateId: String(x.mandate_id), count: n(x.count) })),
    ),
    part(errors, "tokens", [] as AgentTokens[], async () =>
      (
        await q(
          `with recent as (
               select agent_id, date_trunc('minute', occurred_at) as m, sum(input_tokens + output_tokens) as tok,
                      array_agg(distinct mandate_id) filter (where mandate_id is not null) as mandates
                 from public.usage_ledger
                where agent_id is not null and occurred_at > $1::timestamptz - interval '10 minutes'
                  and occurred_at <= $1::timestamptz
                group by 1, 2),
             peak as (
               select distinct on (agent_id) agent_id, tok, m as peak_minute,
                      (select coalesce(array_agg(distinct x), '{}') from recent r2, unnest(r2.mandates) x
                        where r2.agent_id = recent.agent_id) as mandate_ids
                 from recent order by agent_id, tok desc),
             hist as (
               select agent_id, percentile_cont(0.5) within group (order by tok) as median, count(*) as minutes
                 from (select agent_id, date_trunc('minute', occurred_at) as m, sum(input_tokens + output_tokens) as tok
                         from public.usage_ledger
                        where agent_id in (select agent_id from peak)
                          and occurred_at > $1::timestamptz - interval '7 days'
                          and occurred_at <= $1::timestamptz - interval '10 minutes'
                        group by 1, 2) per_minute
                group by agent_id)
             select p.agent_id, p.tok::float8 as last_minute, p.peak_minute, h.median::float8 as median,
                    coalesce(h.minutes, 0)::int as minutes, p.mandate_ids
               from peak p left join hist h using (agent_id)
              where p.tok >= $2::bigint`,
          [nowIso, r.tokensFloorPerMinute],
        )
      ).map((x) => ({
        agentId: String(x.agent_id),
        lastMinute: n(x.last_minute),
        peakMinute: iso(x.peak_minute),
        median7d: nOrNull(x.median),
        sampleMinutes: n(x.minutes),
        mandateIds: ids(x.mandate_ids),
      })),
    ),
    part(errors, "unpriced", [] as UnpricedUse[], async () =>
      (
        await q(
          `select mandate_id, provider, model, count(*)::int as rows, sum(input_tokens + output_tokens)::float8 as tokens
               from public.usage_ledger
              where meter = 'api' and cost_eur = 0 and (input_tokens + output_tokens) > 0
                and recorded_at >= $1::timestamptz - make_interval(mins => $2::int)
              group by 1, 2, 3`,
          [nowIso, config.unpriced.lookbackMinutes],
        )
      ).map((x) => ({
        mandateId: s(x.mandate_id),
        provider: String(x.provider),
        model: s(x.model),
        rows: n(x.rows),
        tokens: n(x.tokens),
      })),
    ),
    part(errors, "heartbeats", [] as Heartbeat[], async () =>
      (await q("select service, beat_at, detail from public.service_heartbeats")).map((x) => ({
        service: String(x.service),
        beatAt: isoOr(x.beat_at, new Date(0).toISOString()),
        detail: obj(x.detail),
      })),
    ),
    part(errors, "mail_refusals", [] as MailRefusal[], async () =>
      // ADR-0026 D6, A1 — a mail call from a key that is not Atlas's mail key. Both mail
      // functions write `actor_key_prefix` / `actor_agent_id` on their refused audit rows.
      (
        await q(
          `select actor_key_prefix, actor_agent_id, count(*)::int as count, max(occurred_at) as last_at
               from public.audit_log
              where outcome = 'refused' and reason = 'not_mail_key'
                and action in ('mail.list', 'mail.body', 'mail.draft', 'mail.invalid', 'mail.grant_request')
                and occurred_at >= least($2::timestamptz, $1::timestamptz - interval '15 minutes')
                and occurred_at <= $1::timestamptz
              group by 1, 2`,
          [nowIso, ownerDayStart],
        )
      ).map((x) => ({
        keyPrefix: s(x.actor_key_prefix),
        agentId: s(x.actor_agent_id),
        count: n(x.count),
        lastAt: isoOr(x.last_at, nowIso),
      })),
    ),
    withHardening
      ? part(errors, "hardening", null as HardeningState | null, () => loadHardening(db, config))
      : Promise.resolve(null),
  ]);

  return {
    now: new Date(nowIso),
    mandates,
    spend,
    providerSpend: providers,
    totalMonthEur: providers.reduce((sum, x) => sum + x.monthEur, 0),
    firstApiUseAt: first,
    subscription: sub,
    refusals,
    taskWork: work,
    taskCreates: creates,
    tokens,
    unpriced,
    heartbeats: beats,
    mailRefusals,
    hardening,
    partErrors: errors,
  };
}

/**
 * torrelume_guard.check_hardening() itself (the verdict; harden grants the sentinel
 * EXECUTE on it and nothing else in torrelume_guard), plus the same facts read from the catalogue for
 * the details (no privilege needed for those).
 */
async function loadGuard(db: Queryable): Promise<HardeningState["guard"]> {
  try {
    const { rows } = await db.query<{ r: unknown }>(
      "select torrelume_guard.check_hardening() as r",
    );
    const answer = s(rows[0]?.r);
    return answer !== null && answer.startsWith("ok")
      ? { ok: true, message: answer }
      : { ok: false, message: answer ?? "check_hardening() gave no answer" };
  } catch (error) {
    // The database's own sentence (check_hardening raises `hardening: …`), not the driver's
    // "error: " prefix, so the event says exactly what the script would say.
    const message =
      error instanceof Error && error.message.trim() !== ""
        ? describeError(error.message, 300)
        : describeError(error, 300);
    return { ok: false, message };
  }
}

async function loadHardening(db: Queryable, config: SentinelConfig): Promise<HardeningState> {
  const guard = await loadGuard(db);
  const fns = Object.keys(config.hardening.auditFnSha256);
  const { rows } = await db.query<Row>(
    `with roles as (select r from unnest($1::text[]) r
                     where r = 'public' or exists (select 1 from pg_catalog.pg_roles where rolname = r)),
          net as (select oid from pg_catalog.pg_namespace where nspname = 'net'),
          audit as (select pg_catalog.to_regclass('public.audit_log') as oid)
     select
       exists (select 1 from net) as net_present,
       coalesce((select array_agg(r order by r) from roles, net
                  where pg_catalog.has_schema_privilege(r, net.oid, 'USAGE')
                     or exists (select 1 from pg_catalog.pg_proc p where p.pronamespace = net.oid
                                 and pg_catalog.has_function_privilege(r, p.oid, 'EXECUTE'))
                     or exists (select 1 from pg_catalog.pg_class c where c.relnamespace = net.oid
                                 and case when c.relkind in ('r', 'p', 'v')
                                          then pg_catalog.has_table_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                                          when c.relkind = 'S'
                                          then pg_catalog.has_sequence_privilege(r, c.oid, 'USAGE,SELECT,UPDATE')
                                          else false end)), '{}') as net_roles,
       (select jsonb_build_object(
          'public.audit_log', (select pg_catalog.pg_get_userbyid(relowner) from pg_catalog.pg_class where oid = audit.oid),
          'public.audit_log_id_seq', (select pg_catalog.pg_get_userbyid(relowner) from pg_catalog.pg_class
                                       where oid = pg_catalog.to_regclass('public.audit_log_id_seq')),
          'public.audit_actor_kind', (select pg_catalog.pg_get_userbyid(typowner) from pg_catalog.pg_type
                                       where oid = pg_catalog.to_regtype('public.audit_actor_kind')),
          'public.audit_outcome', (select pg_catalog.pg_get_userbyid(typowner) from pg_catalog.pg_type
                                    where oid = pg_catalog.to_regtype('public.audit_outcome')))
          || coalesce((select jsonb_object_agg(f, (select pg_catalog.pg_get_userbyid(proowner) from pg_catalog.pg_proc
                                                   where oid = pg_catalog.to_regprocedure(f)))
                         from unnest($2::text[]) f), '{}'::jsonb)
          from audit) as owners,
       coalesce((select jsonb_object_agg(f, (select encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex')
                                              from pg_catalog.pg_proc p where p.oid = pg_catalog.to_regprocedure(f)))
                   from unnest($2::text[]) f), '{}'::jsonb) as fn_sha,
       (select coalesce(array_agg(g.entry order by g.entry), '{}')
          from (select distinct case when a.grantee = 0 then 'public' else pg_catalog.pg_get_userbyid(a.grantee)::text end
                                || '=' || a.privilege_type as entry
                  from pg_catalog.pg_class c, audit, pg_catalog.aclexplode(c.relacl) a
                 where c.oid = audit.oid and a.grantee <> c.relowner) g
         where (select oid from audit) is not null) as acl,
       coalesce((select array_agg(r order by r) from roles, audit
                  where audit.oid is not null and pg_catalog.has_any_column_privilege(r, audit.oid, 'INSERT,UPDATE')
                    and r <> 'postgres'), '{}') as column_writers,
       (select jsonb_build_object(
          'audit_log_append_only', (select t.tgenabled::text from pg_catalog.pg_trigger t
                                     where t.tgrelid = audit.oid and t.tgname = 'audit_log_append_only'),
          'audit_log_guard_insert', (select t.tgenabled::text from pg_catalog.pg_trigger t
                                      where t.tgrelid = audit.oid and t.tgname = 'audit_log_guard_insert'))
          from audit) as triggers,
       (select jsonb_build_object(
          'torrelume_protect_audit_log_drop', (select jsonb_build_object('enabled', e.evtenabled::text,
                                                  'owner', pg_catalog.pg_get_userbyid(e.evtowner))
                                             from pg_catalog.pg_event_trigger e where e.evtname = 'torrelume_protect_audit_log_drop'),
          'torrelume_protect_audit_log_schema', (select jsonb_build_object('enabled', e.evtenabled::text,
                                                    'owner', pg_catalog.pg_get_userbyid(e.evtowner))
                                               from pg_catalog.pg_event_trigger e where e.evtname = 'torrelume_protect_audit_log_schema'))
       ) as event_triggers`,
    [config.hardening.netForbiddenRoles, fns],
  );
  const h = rows[0] ?? {};
  const strMap = (value: unknown): Record<string, string | null> =>
    Object.fromEntries(Object.entries(obj(value)).map(([k, v]) => [k, s(v)]));
  return {
    guard,
    netPresent: h.net_present === true,
    netReachableBy: ids(h.net_roles),
    auditOwners: strMap(h.owners),
    auditFnSha256: strMap(h.fn_sha),
    auditAcl: Array.isArray(h.acl) ? ids(h.acl) : null,
    auditColumnWriters: ids(h.column_writers),
    auditTriggers: strMap(h.triggers),
    eventTriggers: Object.fromEntries(
      Object.entries(obj(h.event_triggers)).map(([k, v]) => {
        const e = obj(v);
        return [
          k,
          s(e.enabled) && s(e.owner)
            ? { enabled: s(e.enabled) as string, owner: s(e.owner) as string }
            : null,
        ];
      }),
    ),
  };
}

/* -------------------------------------------------------------------------- */
/* the ledger puller (torrelume_gateway)                                          */
/* -------------------------------------------------------------------------- */

export function createPgLedgerStore(db: Queryable): LedgerStore {
  return {
    async keyContext(keyId) {
      const { rows } = await db.query<{ ctx: Record<string, unknown> | null }>(
        "select public.gateway_key_context($1::text) as ctx",
        [keyId],
      );
      const ctx = rows[0]?.ctx;
      const mandateId = s(ctx?.mandate_id);
      const meter = s(ctx?.meter);
      if (!mandateId || (meter !== "api" && meter !== "subscription")) return null;
      return { mandateId, meter } satisfies KeyContext;
    },

    async recordUsage(record: UsageRecord) {
      const { rows } = await db.query<{ r: { duplicate?: boolean } }>(
        `select public.record_usage(
           p_source => $1::public.usage_source, p_meter => $2::public.usage_meter, p_provider => $3::text,
           p_mandate_id => $4::uuid, p_model => $5::text,
           p_input_tokens => $6::bigint, p_output_tokens => $7::bigint, p_cached_tokens => $8::bigint,
           p_cost_eur => $9::numeric, p_latency_ms => $10::integer, p_outcome => $11::public.usage_outcome,
           p_external_id => $12::text, p_occurred_at => $13::timestamptz) as r`,
        [
          record.p_source,
          record.p_meter,
          record.p_provider,
          record.p_mandate_id,
          record.p_model,
          record.p_input_tokens,
          record.p_output_tokens,
          record.p_cached_tokens,
          // Exactly the column's 8 decimals: record_usage compares a re-pulled row with the stored
          // one, and 10 decimals against a stored 8 would read as a conflicting duplicate (23505).
          record.p_cost_eur.toFixed(8),
          record.p_latency_ms,
          record.p_outcome,
          record.p_external_id,
          record.p_occurred_at,
        ],
      );
      return { duplicate: rows[0]?.r?.duplicate === true };
    },

    async heartbeat(detail) {
      const { rows } = await db.query<{ prev: Record<string, unknown> | null }>(
        "select public.ledger_heartbeat($1::jsonb) as prev",
        [JSON.stringify(boundedDetail(detail))],
      );
      return obj(rows[0]?.prev);
    },
  };
}
