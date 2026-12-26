/**
 * The Sentinela page's numbers, from `sentinela_overview()` (migration 071).
 *
 * "Today" and "this month" are the **UTC** day and month: the budget windows
 * of the gateway, which resets its calendar-aligned budgets at 00:00 UTC. The page says so.
 *
 * Pure and client-safe: the jsonb in, typed rows out, nothing thrown (a malformed field becomes 0,
 * null or an empty list, like `./briefing`). The caps are the sentinel's own (its heartbeat carries
 * its effective config every tick), so the page and the enforcement never disagree about a number.
 *
 * Also the two judgements the page draws as colour (docs/03: Teal flowing, Orange / Terracotta
 * urgency):
 *   - `spendTone(used, cap)`: < 50 % teal, 50–80 % orange (the digest band), ≥ 80 % terracotta
 *     (alert; 100 % is the gateway's refusal), ADR-0021 D4;
 *   - `windowTone(pct, limit)`: below 85 % of the limit teal, then orange, terracotta at the limit
 *     (where automation on the subscription pauses, D2b).
 */
import { tr } from "@/i18n/sentinel";
import { ageMs } from "./time";

export type Tone = "teal" | "orange" | "terracotta" | "muted";

export interface SpendSplit {
  readonly todayEur: number;
  readonly monthEur: number;
}

export interface ProviderSpend extends SpendSplit {
  readonly provider: string;
  readonly monthCapEur: number | null;
}

export interface AgentSpend extends SpendSplit {
  readonly agentId: string | null;
  readonly slug: string | null;
  readonly name: string | null;
}

/**
 * One row of the "Projeto" breakdown. Gateway calls carry no project, so
 * the database attributes a row without one through its mandate: a mandate with exactly one
 * project → that project (`projectId` set); a mandate with several, or none → its own row
 * (`mandateId` set, `projectId` null); only spend with no mandate at all is "sem projeto".
 */
export interface ProjectSpend extends SpendSplit {
  readonly projectId: string | null;
  readonly name: string | null;
  /** Set on a mandate's own row (several or no projects); null otherwise. */
  readonly mandateId: string | null;
  /** That mandate's agent slug. */
  readonly mandateSlug: string | null;
  /** How many projects that mandate covers (0 or ≥ 2 on such a row). */
  readonly mandateProjects: number | null;
  /** What the page prints (`projectSpendLabel`). */
  readonly label: string;
}

/**
 * The name of a project-breakdown row: the project's name; "vários projetos (mandato
 * builder-1)" / "nenhum projeto (mandato builder-1)" for a mandate's own row (its agent's slug, or
 * the mandate's short id); "sem projeto" only for spend with no mandate at all.
 */
export function projectSpendLabel(row: {
  readonly projectId: string | null;
  readonly name: string | null;
  readonly mandateId: string | null;
  readonly mandateSlug: string | null;
  readonly mandateProjects: number | null;
}): string {
  if (row.projectId !== null) return row.name ?? tr("removed project");
  if (row.mandateId !== null) {
    const who = row.mandateSlug ?? row.mandateId.slice(0, 8);
    return (row.mandateProjects ?? 0) > 1
      ? tr("several projects (mandate {who})", { who })
      : tr("no project (mandate {who})", { who });
  }
  return tr("no project");
}

export interface Heartbeat {
  readonly service: string;
  readonly beatAt: string | null;
  /** Minutes since the last beat; null = never beat. */
  readonly ageMinutes: number | null;
  /** The tick's own verdict (`detail.ok`); null when the service never said. */
  readonly detailOk: boolean | null;
  /** Fresh (< 15 min) and the tick said ok. */
  readonly ok: boolean;
  /** The reconciler's view of the gateway (`ok`, `not_configured`, `unreachable`, …). */
  readonly gateway: string | null;
}

export interface SubscriptionSample {
  readonly occurredAt: string;
  readonly fiveHourPct: number | null;
  readonly sevenDayPct: number | null;
  readonly fiveHourResetsAt: string | null;
  /** The seven-day window's own column; null when the row has none. */
  readonly sevenDayResetsAt: string | null;
  readonly source: string | null;
  readonly agentSlug: string | null;
}

export interface SentinelaOverview {
  readonly now: string;
  readonly spend: SpendSplit & {
    readonly byProvider: readonly ProviderSpend[];
    readonly byAgent: readonly AgentSpend[];
    readonly byProject: readonly ProjectSpend[];
    readonly byMandate: Readonly<Record<string, SpendSplit>>;
  };
  readonly caps: {
    readonly monthTotalEur: number | null;
    readonly mode: "soft" | "hard" | null;
    readonly softUntil: string | null;
  };
  readonly subscription: SubscriptionSample | null;
  readonly subscriptionLimits: { readonly fiveHourPct: number; readonly sevenDayPct: number };
  readonly heartbeats: readonly Heartbeat[];
}

/** The three companion services (migration 050); each is listed even before its first beat. */
export const SERVICES = ["sentinel", "ledger_puller", "reconciler"] as const;
export const SERVICE_LABEL: Readonly<Record<string, string>> = {
  sentinel: tr("Sentinel"),
  ledger_puller: tr("Ledger reader (gateway)"),
  reconciler: tr("Gateway reconciler"),
};
/** ADR-0021 D4 "Liveness": alert after 15 minutes without a heartbeat. */
export const HEARTBEAT_STALE_MINUTES = 15;

type J = Record<string, unknown>;
const o = (v: unknown): J =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as J) : {};
const a = (v: unknown): J[] => (Array.isArray(v) ? v.map(o) : []);
const num = (v: unknown): number => {
  const x = typeof v === "number" ? v : typeof v === "string" ? Number(v) : Number.NaN;
  return Number.isFinite(x) ? x : 0;
};
const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const x = typeof v === "number" ? v : typeof v === "string" ? Number(v) : Number.NaN;
  return Number.isFinite(x) ? x : null;
};
const str = (v: unknown, max = 200): string | null =>
  typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;
const isoOrNull = (v: unknown): string | null => {
  const s = str(v, 64);
  return s !== null && Number.isFinite(Date.parse(s)) ? s : null;
};
const round = (x: number): number => Math.round(x * 1e6) / 1e6;

export function parseSentinelaOverview(raw: unknown, now: Date): SentinelaOverview {
  const data = o(raw);
  const spend = o(data.spend);
  const heartbeatRows = a(data.heartbeats);
  const sentinelBeat = heartbeatRows.find((h) => h.service === "sentinel");
  const caps = o(sentinelBeat?.caps);
  const providerCaps = o(caps.month_by_provider_eur);
  const limits = o(sentinelBeat?.subscription_limits);

  const split = (row: J): SpendSplit => ({
    todayEur: round(num(row.today_eur)),
    monthEur: round(num(row.month_eur)),
  });

  const byMandate: Record<string, SpendSplit> = {};
  for (const row of a(spend.by_mandate)) {
    const id = str(row.mandate_id, 64);
    if (id !== null) byMandate[id] = split(row);
  }

  const beats = new Map<string, Heartbeat>();
  for (const row of heartbeatRows) {
    const service = str(row.service, 40);
    if (service === null) continue;
    const beatAt = isoOrNull(row.beat_at);
    const age = beatAt === null ? null : Math.max(0, Math.floor(ageMs(now, beatAt) / 60_000));
    const detailOk = typeof row.ok === "boolean" ? row.ok : null;
    beats.set(service, {
      service,
      beatAt,
      ageMinutes: age !== null && Number.isFinite(age) ? age : null,
      detailOk,
      ok: age !== null && age < HEARTBEAT_STALE_MINUTES && detailOk !== false,
      gateway: str(row.gateway, 40),
    });
  }
  const heartbeats: Heartbeat[] = SERVICES.map(
    (service) =>
      beats.get(service) ?? {
        service,
        beatAt: null,
        ageMinutes: null,
        detailOk: null,
        ok: false,
        gateway: null,
      },
  );
  for (const [service, beat] of beats)
    if (!SERVICES.includes(service as never)) heartbeats.push(beat);

  const sub = data.subscription === null ? null : o(data.subscription);
  const subscription: SubscriptionSample | null =
    sub !== null && isoOrNull(sub.occurred_at) !== null
      ? {
          occurredAt: isoOrNull(sub.occurred_at) as string,
          fiveHourPct: numOrNull(sub.five_hour_pct),
          sevenDayPct: numOrNull(sub.seven_day_pct),
          fiveHourResetsAt: isoOrNull(sub.resets_at),
          sevenDayResetsAt: isoOrNull(sub.seven_day_resets_at),
          source: str(sub.source, 40),
          agentSlug: str(sub.agent_slug, 64),
        }
      : null;

  return {
    now: now.toISOString(),
    spend: {
      todayEur: round(num(spend.today_eur)),
      monthEur: round(num(spend.month_eur)),
      byProvider: a(spend.by_provider).map((row) => {
        const provider = str(row.provider, 40) ?? "?";
        return {
          provider,
          ...split(row),
          monthCapEur: provider in providerCaps ? numOrNull(providerCaps[provider]) : null,
        };
      }),
      byAgent: a(spend.by_agent).map((row) => ({
        agentId: str(row.agent_id, 64),
        slug: str(row.slug, 64),
        name: str(row.name, 120),
        ...split(row),
      })),
      byProject: a(spend.by_project).map((row) => {
        const project = {
          projectId: str(row.project_id, 64),
          name: str(row.name, 120),
          mandateId: str(row.mandate_id, 64),
          mandateSlug: str(row.mandate_slug, 64),
          mandateProjects: numOrNull(row.mandate_projects),
        };
        return { ...project, label: projectSpendLabel(project), ...split(row) };
      }),
      byMandate,
    },
    caps: {
      monthTotalEur: numOrNull(caps.month_total_eur),
      mode: caps.mode === "soft" || caps.mode === "hard" ? caps.mode : null,
      softUntil: isoOrNull(caps.soft_until),
    },
    subscription,
    subscriptionLimits: {
      fiveHourPct: numOrNull(limits.five_hour_pct) ?? 70,
      sevenDayPct: numOrNull(limits.seven_day_pct) ?? 80,
    },
    heartbeats,
  };
}

/**
 * How a companion service is doing. `unset`: it was never set up, which is fine: the sentinel and the
 * LLM gateway are optional, and the kill switch and the mandates work without them. A service that beat
 * once and went silent is `down`, and so is a gateway companion that never beat although the app has a
 * gateway.
 */
export type ServiceState = "ok" | "down" | "unset";

export function serviceState(beat: Heartbeat, gatewayConfigured: boolean): ServiceState {
  if (beat.ok) return "ok";
  if (beat.beatAt === null) {
    return beat.service !== "sentinel" && gatewayConfigured ? "down" : "unset";
  }
  // The scheduled call ran on an install with no gateway: there is nothing for it to reconcile.
  if (beat.gateway === "not_configured" && !gatewayConfigured && beat.detailOk !== false) {
    return "unset";
  }
  return "down";
}

/** A sentinel has run on this install: it watches the services and sends the alerts. */
export const isWatched = (heartbeats: readonly Heartbeat[]): boolean =>
  heartbeats.some((beat) => beat.service === "sentinel" && beat.beatAt !== null);

/** ADR-0021 D4: 50 % → digest, 80 % → alert, 100 % → the gateway refuses. */
export function spendTone(used: number, cap: number | null): Tone {
  if (cap === null || cap <= 0) return "muted";
  const share = used / cap;
  if (share >= 0.8) return "terracotta";
  if (share >= 0.5) return "orange";
  return "teal";
}

/** D2b: automation on the subscription pauses at the limit (70 % / 80 % by default). */
export function windowTone(pct: number | null, limit: number): Tone {
  if (pct === null) return "muted";
  if (pct >= limit) return "terracotta";
  if (pct >= limit * 0.85) return "orange";
  return "teal";
}

/**
 * The soft period (ADR-0021 D2b): for the first two weeks of measured use the monthly cap only warns.
 * Shown whenever the sentinel has not said `hard` (no sentinel yet, or no API use yet, is
 * measurement too).
 */
export function isMeasuring(caps: SentinelaOverview["caps"]): boolean {
  return caps.mode !== "hard";
}
