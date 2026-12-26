/** The database functions the demo answers, written from their SQL in `supabase/migrations`. */
import { StoreError, type Json, type Row } from "./types";
import type { SupportedRpc } from "./schema";
import type { Sandbox } from "./sandbox";
import type { RowSource } from "./query";
import { parseFilter } from "./parse";
import { insertRows, updateRows } from "./write";
import { timestampText } from "./values";
import type { Work } from "./work";

export type RpcContext = {
  readonly source: RowSource;
  /** Opens the visitor's sandbox: only a function that writes calls it. */
  readonly sandbox: () => Sandbox;
  readonly now: number;
  readonly work: Work;
};

type Args = Readonly<Record<string, Json | undefined>>;

const text = (args: Args, name: string): string => {
  const value = args[name];
  if (typeof value !== "string") throw new StoreError(400, "22023", `${name} is required`);
  return value;
};

/** `decide_approval`: the decision, the task it unblocks and the event, or nothing at all. */
function decideApproval(args: Args, context: RpcContext): Json {
  const id = text(args, "p_approval_id");
  const pending = context
    .source("approvals")
    .find((row) => row.id === id && row.decision === "pending");
  if (pending === undefined) return { decided: false };
  const sandbox = context.sandbox();
  const taskId = pending.task_id as string;
  const decision = text(args, "p_decision");
  updateRows(
    sandbox,
    "approvals",
    [parseFilter("id", `eq.${id}`)],
    {
      decision,
      answer_md: args.p_answer_md ?? null,
      decided_via: args.p_decided_via ?? null,
      decided_at: args.p_decided_at ?? null,
    },
    context.now,
    context.work,
  );
  updateRows(
    sandbox,
    "tasks",
    [parseFilter("id", `eq.${taskId}`)],
    { is_ai_blocker: false, status: "todo" },
    context.now,
    context.work,
  );
  const payload = args.p_payload;
  insertRows(
    sandbox,
    "task_events",
    [
      {
        task_id: taskId,
        type: "approval.decided",
        actor: text(args, "p_actor"),
        payload: {
          ...(typeof payload === "object" && payload !== null && !Array.isArray(payload)
            ? payload
            : {}),
          approval_id: id,
        },
      },
    ],
    {},
    context.now,
    context.work,
  );
  return { decided: true, task_id: taskId, approval_id: id, decision };
}

function resolveEvent(args: Args, context: RpcContext): Json {
  const id = Number(args.p_event_id);
  const event = context.source("sentinel_events").find((row) => row.id === id);
  if (event === undefined) return { ok: false, reason: "not_found", event_id: id };
  if (event.resolved_at !== null) {
    return { ok: true, changed: false, event_id: id, resolved_at: event.resolved_at ?? null };
  }
  const resolvedAt = timestampText(context.now);
  updateRows(
    context.sandbox(),
    "sentinel_events",
    [parseFilter("id", `eq.${id}`)],
    { resolved_at: resolvedAt },
    context.now,
    context.work,
  );
  return { ok: true, changed: true, event_id: id, resolved_at: resolvedAt };
}

/** How long ago each companion service last reported. They "run" as long as the demo does. */
const LIVE_BEATS: Readonly<Record<string, number>> = {
  sentinel: 38_000,
  ledger_puller: 95_000,
  reconciler: 220_000,
};

function overview(args: Args, context: RpcContext): Json {
  const at = typeof args.p_now === "string" ? Date.parse(args.p_now) : Number.NaN;
  const now = Number.isFinite(at) ? at : context.now;
  const date = new Date(now);
  const dayStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);

  const byId = (table: string): Map<Json, Row> =>
    new Map(context.source(table).map((row) => [row.id ?? null, row]));
  const mandates = byId("mandates");
  const agents = byId("agents");
  const projects = byId("projects");
  const projectIds = (mandate: Row | undefined): Json[] =>
    Array.isArray(mandate?.project_ids) ? mandate.project_ids : [];

  const usage = context.source("usage_ledger").map((row) => ({
    row,
    at: Date.parse(String(row.occurred_at)),
    cost: Number(row.cost_eur),
  }));
  const spent = usage.filter((u) => u.row.meter === "api" && u.at >= monthStart && u.at < now);

  /** Sums per group, dearest first, like the function's `order by month_eur desc`. */
  const group = (keyOf: (row: Row) => string | null) => {
    const sums = new Map<string, { today_eur: number; month_eur: number }>();
    for (const { row, at: when, cost } of spent) {
      const key = keyOf(row);
      if (key === null) continue;
      const sum = sums.get(key) ?? { today_eur: 0, month_eur: 0 };
      sum.month_eur += cost;
      if (when >= dayStart) sum.today_eur += cost;
      sums.set(key, sum);
    }
    return [...sums].sort(([, a], [, b]) => b.month_eur - a.month_eur);
  };
  const total = (from: number): number =>
    spent.reduce((sum, u) => (u.at >= from ? sum + u.cost : sum), 0);

  const sample = usage
    .filter((u) => u.row.meter === "subscription" && u.at <= now)
    .sort((a, b) => b.at - a.at)[0]?.row;

  return {
    now: timestampText(now),
    day_start: timestampText(dayStart),
    month_start: timestampText(monthStart),
    spend: {
      today_eur: total(dayStart),
      month_eur: total(monthStart),
      by_provider: group((row) => String(row.provider)).map(([provider, sums]) => ({
        provider,
        ...sums,
      })),
      by_agent: group((row) => String(row.agent_id)).map(([id, sums]) => ({
        agent_id: id,
        slug: agents.get(id)?.slug ?? null,
        name: agents.get(id)?.name ?? null,
        ...sums,
      })),
      by_project: group((row) => {
        const covered = projectIds(mandates.get(row.mandate_id ?? null));
        const project = row.project_id ?? (covered.length === 1 ? covered[0] : null);
        return project ? `project:${String(project)}` : `mandate:${String(row.mandate_id)}`;
      }).map(([key, sums]) => {
        const id = key.slice(8);
        const mandate = key.startsWith("mandate:") ? mandates.get(id) : undefined;
        return {
          project_id: mandate === undefined ? id : null,
          name: mandate === undefined ? (projects.get(id)?.name ?? null) : null,
          mandate_id: mandate === undefined ? null : id,
          mandate_slug: agents.get(mandate?.agent_id ?? null)?.slug ?? null,
          mandate_projects: mandate === undefined ? null : projectIds(mandate).length,
          ...sums,
        };
      }),
      by_mandate: group((row) => (row.mandate_id === null ? null : String(row.mandate_id))).map(
        ([id, sums]) => ({ mandate_id: id, ...sums }),
      ),
    },
    subscription:
      sample === undefined
        ? null
        : {
            occurred_at: sample.occurred_at ?? null,
            five_hour_pct: sample.five_hour_pct ?? null,
            seven_day_pct: sample.seven_day_pct ?? null,
            resets_at: sample.resets_at ?? null,
            seven_day_resets_at: sample.seven_day_resets_at ?? null,
            source: sample.source ?? null,
            mandate_id: sample.mandate_id ?? null,
            agent_slug: agents.get(sample.agent_id ?? null)?.slug ?? null,
          },
    heartbeats: context.source("service_heartbeats").map((beat) => {
      const detail = (beat.detail ?? {}) as Record<string, Json>;
      const age = LIVE_BEATS[String(beat.service)];
      return {
        service: beat.service ?? null,
        beat_at: age === undefined ? (beat.beat_at ?? null) : timestampText(now - age),
        prev_beat_at:
          age === undefined ? (beat.prev_beat_at ?? null) : timestampText(now - 2 * age),
        beats: beat.beats ?? null,
        ok: detail.ok ?? null,
        gateway: detail.gateway ?? null,
        caps: detail.caps ?? null,
        subscription_limits: detail.subscription_limits ?? null,
      };
    }),
  };
}

const HANDLERS: Readonly<Record<SupportedRpc, (args: Args, context: RpcContext) => Json>> = {
  atlas_call_voice_stopped: () => false,
  decide_approval: decideApproval,
  // Not a password: the fake mail server (`../imap.ts`) takes any, and no real one is reachable.
  mail_account_password: () => "demo",
  sentinel_event_resolve: resolveEvent,
  sentinela_overview: overview,
};

export const runRpc = (name: SupportedRpc, args: Args, context: RpcContext): Json =>
  HANDLERS[name](args, context);
