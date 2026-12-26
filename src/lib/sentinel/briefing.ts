/**
 * The "Sentinela" section of the 08:30 briefing (ADR-0021 D5: everything that is not one
 * of the four immediate reasons waits for it).
 *
 * `buildSentinelaSection` is pure: the jsonb of `sentinel_briefing()` (migration 052, service_role)
 * in, the section out. The caps it compares against are the sentinel's own, read from its
 * heartbeat (the sentinel writes its effective config there each tick), so the briefing and the
 * enforcement can never disagree about the numbers. Unknown or malformed input degrades to empty
 * lists, never a thrown briefing.
 *
 * Spend "yesterday" and "this month" are the **UTC** day and month, the gateway's budget windows;
 * refused attempts "yesterday" are the owner's day (`APP_TIMEZONE`), like the
 * sentinel's own daily refusal count: not a budget. Spend per project attributes gateway calls
 * through their mandate (`projectSpendLabel`).
 */
import { tr } from "@/i18n/sentinel";
import { z } from "zod";

import { projectSpendLabel } from "./overview";
import { classifyGatewayRefusal, classifyRefusal, type RefusalKind } from "./refusals";
import { formatEur, formatPct } from "./rules";
import { ageMs } from "./time";

/* -------------------------------------------------------------------------- */
/* the section (part of GET /api/agent/briefing, additive)                    */
/* -------------------------------------------------------------------------- */

const eur = z.number();
const nullableEur = z.number().nullable();

export const sentinelaSectionSchema = z.object({
  spend: z.object({
    yesterday_eur: eur,
    month_eur: eur,
    month_cap_eur: nullableEur,
    cap_mode: z.enum(["soft", "hard"]).nullable(),
    by_provider: z.array(
      z.object({
        provider: z.string(),
        yesterday_eur: eur,
        month_eur: eur,
        month_cap_eur: nullableEur,
      }),
    ),
    by_agent: z.array(
      z.object({
        slug: z.string().nullable(),
        yesterday_eur: eur,
        month_eur: eur,
        month_budget_eur: nullableEur,
      }),
    ),
    /**
     * `kind`: `project` (the row's own project, or its mandate's only one;
     * `name` = the project's name), `mandate` (a mandate covering several or no projects: `name` =
     * "vários projetos (mandato builder-1)" / "nenhum projeto (mandato builder-1)"), `none` (spend
     * with no mandate at all: `name` null, "sem projeto").
     */
    by_project: z.array(
      z.object({
        name: z.string().nullable(),
        kind: z.enum(["project", "mandate", "none"]),
        yesterday_eur: eur,
        month_eur: eur,
      }),
    ),
  }),
  subscription: z
    .object({
      occurred_at: z.string(),
      five_hour_pct: z.number().nullable(),
      seven_day_pct: z.number().nullable(),
      /** The sampled window's reset; the five-hour one on the hooks' claude_statusline rows. */
      resets_at: z.string().nullable(),
      /** The seven-day window's reset (null when the sample does not carry it). */
      seven_day_resets_at: z.string().nullable(),
      limits: z.object({ five_hour_pct: z.number(), seven_day_pct: z.number() }),
    })
    .nullable(),
  /**
   * Refused attempts yesterday. `scope` = outside the mandate (what the out-of-mandate rule counts:
   * refusals.ts), `after_pause` = "chamadas depois de pausa" (a paused, expired or revoked mandate,
   * key or agent still being called; never counted by the rule), `ordinary` =
   * bad input, rate limits, budget refusals and other errors (a digest statistic only).
   */
  refused: z.object({
    scope: z.number().int(),
    after_pause: z.number().int(),
    ordinary: z.number().int(),
    unknown_key: z.number().int(),
    top: z.array(
      z.object({
        slug: z.string().nullable(),
        reason: z.string(),
        kind: z.enum(["scope", "after_pause", "ordinary"]),
        count: z.number().int(),
      }),
    ),
  }),
  expiring: z.array(
    z.object({
      mandate_id: z.string(),
      slug: z.string().nullable(),
      role: z.string().nullable(),
      status: z.string(),
      expires_at: z.string(),
    }),
  ),
  events: z.object({
    open: z.object({
      digest: z.number().int(),
      alert: z.number().int(),
      critical: z.number().int(),
    }),
    unnotified_critical: z.number().int(),
    latest: z.array(
      z.object({
        id: z.number().int(),
        created_at: z.string(),
        rule: z.string(),
        severity: z.string(),
        summary: z.string().nullable(),
        notified: z.boolean(),
      }),
    ),
  }),
  services: z.array(
    z.object({
      service: z.string(),
      beat_at: z.string(),
      age_minutes: z.number().int(),
      ok: z.boolean(),
    }),
  ),
});

export type SentinelaSection = z.infer<typeof sentinelaSectionSchema>;

/* -------------------------------------------------------------------------- */
/* from sentinel_briefing() jsonb                                             */
/* -------------------------------------------------------------------------- */

type J = Record<string, unknown>;
const o = (v: unknown): J =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as J) : {};
const a = (v: unknown): J[] => (Array.isArray(v) ? v.map(o) : []);
const num = (v: unknown): number => {
  const x = typeof v === "number" ? v : typeof v === "string" ? Number(v) : Number.NaN;
  return Number.isFinite(x) ? x : 0;
};
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
const str = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 ? v.slice(0, 200) : null;
const round = (x: number): number => Math.round(x * 10_000) / 10_000;

/** Services whose heartbeat age is reported; older than this many minutes is not ok. */
const SERVICE_STALE_MINUTES = 15;

export function buildSentinelaSection(raw: unknown, now: Date): SentinelaSection {
  const data = o(raw);
  const spend = o(data.spend);
  const yesterday = o(spend.yesterday);
  const month = o(spend.month);
  const heartbeats = a(data.heartbeats);
  const sentinelDetail = o(heartbeats.find((h) => h.service === "sentinel")?.detail);
  const caps = o(sentinelDetail.caps);
  const byProviderCap = o(caps.month_by_provider_eur);
  const limits = o(sentinelDetail.subscription_limits);

  const merge = <K extends string>(key: K, field: string) => {
    const out = new Map<string, { key: string | null; yesterday: number; month: number }>();
    for (const [window, list] of [
      ["yesterday", a(yesterday[field])],
      ["month", a(month[field])],
    ] as const) {
      for (const row of list) {
        const name = str(row[key]);
        const id = str(row[field === "by_agent" ? "agent_id" : "provider"]) ?? "∅";
        const bucket = out.get(id) ?? { key: name, yesterday: 0, month: 0 };
        bucket[window] += num(row.eur);
        bucket.key ??= name;
        out.set(id, bucket);
      }
    }
    return [...out.values()].sort((x, y) => y.month - x.month || y.yesterday - x.yesterday);
  };

  // By project: keyed by project, else by mandate (several or no projects), else "sem projeto".
  const projects = new Map<
    string,
    { kind: "project" | "mandate" | "none"; name: string | null; yesterday: number; month: number }
  >();
  for (const [window, list] of [
    ["yesterday", a(yesterday.by_project)],
    ["month", a(month.by_project)],
  ] as const) {
    for (const row of list) {
      const ref = {
        projectId: str(row.project_id),
        name: str(row.name),
        mandateId: str(row.mandate_id),
        mandateSlug: str(row.mandate_slug),
        mandateProjects: numOrNull(row.mandate_projects),
      };
      const kind = ref.projectId ? "project" : ref.mandateId ? "mandate" : "none";
      const id =
        kind === "project" ? `p:${ref.projectId}` : kind === "mandate" ? `m:${ref.mandateId}` : "∅";
      const bucket = projects.get(id) ?? {
        kind,
        name: kind === "none" ? null : projectSpendLabel(ref),
        yesterday: 0,
        month: 0,
      };
      bucket[window] += num(row.eur);
      projects.set(id, bucket);
    }
  }

  const agentBudgets = new Map(
    a(data.agent_month_budgets).map((b) => [str(b.slug), numOrNull(b.eur_per_month)]),
  );
  const sub = data.subscription === null ? null : o(data.subscription);
  const refused = o(data.refused);
  const events = o(data.events);
  const capMode = caps.mode === "soft" || caps.mode === "hard" ? caps.mode : null;

  const section: SentinelaSection = {
    spend: {
      yesterday_eur: round(num(yesterday.total_eur)),
      month_eur: round(num(month.total_eur)),
      month_cap_eur: numOrNull(caps.month_total_eur),
      cap_mode: capMode,
      by_provider: merge("provider", "by_provider").map((p) => ({
        provider: p.key ?? "?",
        yesterday_eur: round(p.yesterday),
        month_eur: round(p.month),
        month_cap_eur: p.key && p.key in byProviderCap ? numOrNull(byProviderCap[p.key]) : null,
      })),
      by_agent: merge("slug", "by_agent").map((g) => ({
        slug: g.key,
        yesterday_eur: round(g.yesterday),
        month_eur: round(g.month),
        month_budget_eur: agentBudgets.get(g.key) ?? null,
      })),
      by_project: [...projects.values()]
        .sort((x, y) => y.month - x.month || y.yesterday - x.yesterday)
        .map((p) => ({
          name: p.name,
          kind: p.kind,
          yesterday_eur: round(p.yesterday),
          month_eur: round(p.month),
        })),
    },
    subscription:
      sub && str(sub.occurred_at)
        ? {
            occurred_at: str(sub.occurred_at) ?? "",
            five_hour_pct: numOrNull(sub.five_hour_pct),
            seven_day_pct: numOrNull(sub.seven_day_pct),
            resets_at: str(sub.resets_at),
            seven_day_resets_at: str(sub.seven_day_resets_at),
            limits: {
              five_hour_pct: numOrNull(limits.five_hour_pct) ?? 70,
              seven_day_pct: numOrNull(limits.seven_day_pct) ?? 80,
            },
          }
        : null,
    refused: refusedOf(refused),
    expiring: a(data.expiring).flatMap((m) => {
      const id = str(m.mandate_id);
      const expires = str(m.expires_at);
      return id && expires
        ? [
            {
              mandate_id: id,
              slug: str(m.slug),
              role: str(m.role),
              status: str(m.status) ?? "?",
              expires_at: expires,
            },
          ]
        : [];
    }),
    events: {
      open: {
        digest: Math.trunc(num(events.open_digest)),
        alert: Math.trunc(num(events.open_alert)),
        critical: Math.trunc(num(events.open_critical)),
      },
      unnotified_critical: Math.trunc(num(events.unnotified_critical)),
      latest: a(events.latest).flatMap((e) => {
        const created = str(e.created_at);
        const rule = str(e.rule);
        return created && rule
          ? [
              {
                id: Math.trunc(num(e.id)),
                created_at: created,
                rule,
                severity: str(e.severity) ?? "digest",
                summary: str(e.summary),
                notified: e.notified === true,
              },
            ]
          : [];
      }),
    },
    services: heartbeats.flatMap((h) => {
      const service = str(h.service);
      const beat = str(h.beat_at);
      if (!service || !beat) return [];
      const age = Math.max(0, Math.floor(ageMs(now, beat) / 60_000));
      const detailOk = o(h.detail).ok !== false;
      return [
        {
          service,
          beat_at: beat,
          age_minutes: Number.isFinite(age) ? age : 99_999,
          ok: age < SERVICE_STALE_MINUTES && detailOk,
        },
      ];
    }),
  };
  return sentinelaSectionSchema.parse(section);
}

const KIND_ORDER: Readonly<Record<RefusalKind, number>> = { scope: 0, after_pause: 1, ordinary: 2 };

function refusedOf(refused: J): SentinelaSection["refused"] {
  let scope = 0;
  let afterPause = 0;
  let ordinary = 0;
  for (const r of a(refused.audit_by_reason)) {
    const count = Math.trunc(num(r.count));
    const kind = classifyRefusal(str(r.reason));
    if (kind === "scope") scope += count;
    else if (kind === "after_pause") afterPause += count;
    else ordinary += count;
  }
  for (const r of a(refused.gateway_by_outcome)) {
    const count = Math.trunc(num(r.count));
    // refusals.ts decides; a gateway call to a key a pause or the kill switch disabled
    // (`refused_paused`) is "depois de pausa" there, never scope.
    const kind = classifyGatewayRefusal(str(r.outcome));
    if (kind === "scope") scope += count;
    else if (kind === "after_pause") afterPause += count;
    else ordinary += count;
  }
  const top = [
    ...a(refused.audit).map((r) => {
      const reason = str(r.reason) ?? "?";
      return {
        slug: str(r.slug),
        reason,
        kind: classifyRefusal(reason),
        count: Math.trunc(num(r.count)),
      };
    }),
    ...a(refused.gateway).map((r) => {
      const reason = str(r.outcome) ?? "?";
      return {
        slug: str(r.slug),
        reason,
        kind: classifyGatewayRefusal(reason),
        count: Math.trunc(num(r.count)),
      };
    }),
  ]
    // scope refusals first (they are the ones that can mean a prompt injection), then calls after
    // a pause, then the rest
    .sort((x, y) =>
      x.kind === y.kind ? y.count - x.count : KIND_ORDER[x.kind] - KIND_ORDER[y.kind],
    )
    .slice(0, 5);
  return {
    scope,
    after_pause: afterPause,
    ordinary,
    unknown_key: Math.trunc(num(refused.audit_unknown_key)),
    top,
  };
}

/* -------------------------------------------------------------------------- */
/* the sentence Atlas reads                                                   */
/* -------------------------------------------------------------------------- */

export function sentinelaTextPt(section: SentinelaSection): string {
  const parts: string[] = [];
  const s = section.spend;
  // Sub-cent amounts keep 4 decimals ("0,0023 €"), never "0,00 €" (rules.ts formatEur).
  const amounts = { yesterday: formatEur(s.yesterday_eur), month: formatEur(s.month_eur) };
  if (s.month_cap_eur === null) {
    parts.push(tr("API yesterday {yesterday}, this month {month}", amounts));
  } else {
    const capped = { ...amounts, cap: formatEur(s.month_cap_eur) };
    parts.push(
      s.cap_mode === "soft"
        ? tr("API yesterday {yesterday}, this month {month} of {cap} (soft limit)", capped)
        : tr("API yesterday {yesterday}, this month {month} of {cap}", capped),
    );
  }
  if (section.subscription) {
    const sub = section.subscription;
    const w = [
      sub.five_hour_pct !== null ? `5h ${formatPct(sub.five_hour_pct)}` : null,
      sub.seven_day_pct !== null ? `7d ${formatPct(sub.seven_day_pct)}` : null,
    ].filter(Boolean);
    if (w.length) parts.push(tr("subscription {value}", { value: w.join(", ") }));
  }
  const { scope, after_pause: afterPause, ordinary } = section.refused;
  if (scope > 0)
    parts.push(
      scope === 1
        ? tr("{scope} request refused outside the mandate yesterday", { scope })
        : tr("{scope} requests refused outside the mandate yesterday", { scope }),
    );
  if (afterPause > 0)
    parts.push(
      afterPause === 1
        ? tr("{afterPause} call after a pause", { afterPause })
        : tr("{afterPause} calls after a pause", { afterPause }),
    );
  if (ordinary > 0)
    parts.push(
      ordinary === 1
        ? tr("{ordinary} ordinary error", { ordinary })
        : tr("{ordinary} ordinary errors", { ordinary }),
    );
  if (section.expiring.length > 0) {
    parts.push(
      section.expiring.length === 1
        ? tr("{count} mandate expires within 7 days", { count: section.expiring.length })
        : tr("{count} mandates expire within 7 days", { count: section.expiring.length }),
    );
  }
  const open = section.events.open;
  const total = open.digest + open.alert + open.critical;
  if (total > 0) {
    const sev = [
      open.critical
        ? open.critical === 1
          ? tr("{critical} critical", { critical: open.critical })
          : tr("{critical} critical", { critical: open.critical }, "plural")
        : null,
      open.alert
        ? open.alert === 1
          ? tr("{n} alert", { n: open.alert })
          : tr("{n} alerts", { n: open.alert })
        : null,
    ]
      .filter(Boolean)
      .join(", ");
    const events =
      total === 1 ? tr("{total} open event", { total }) : tr("{total} open events", { total });
    parts.push(sev ? `${events} (${sev})` : events);
  }
  const down = section.services.filter((svc) => !svc.ok).map((svc) => svc.service);
  if (down.length > 0) parts.push(tr("no heartbeat: {value}", { value: down.join(", ") }));
  return tr("Sentinel: {value}.", { value: parts.join("; ") });
}
