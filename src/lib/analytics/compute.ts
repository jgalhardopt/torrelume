/**
 * The analytics roll-up, as a pure function.
 *
 * Delegation, completion and Atlas outcomes are all recorded, but nothing ever read them back. This
 * folds a bounded set of rows into the numbers that say whether the fleet is healthy: how much work
 * is open, how long a task takes end to end, who is carrying it, and how decisions are going. Kept
 * pure so the arithmetic (medians, open/done boundaries) is tested without Supabase.
 */

import { langTag } from "@/i18n/config";
import { tr } from "@/i18n/pages";
export interface AnalyticsTask {
  readonly id: string;
  readonly assignee_id: string | null;
  readonly status: string;
  readonly created_at: string;
  readonly completed_at: string | null;
  readonly archived_at: string | null;
  readonly deleted_at: string | null;
  readonly is_ai_blocker: boolean;
}

export interface AnalyticsAgent {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
}

export interface AnalyticsApproval {
  readonly decision: string;
  readonly decided_at: string | null;
}

export interface AnalyticsDecision {
  readonly verdict: string;
  readonly created_at: string;
}

export interface AgentStat {
  readonly id: string | null;
  readonly name: string;
  readonly kind: string;
  readonly open: number;
  readonly done: number;
  readonly blocked: number;
}

export interface AnalyticsReport {
  readonly totals: {
    readonly open: number;
    readonly done: number;
    readonly hitl: number;
    readonly archived: number;
    readonly deleted: number;
  };
  readonly cycle: { readonly count: number; readonly medianHours: number | null };
  readonly agents: readonly AgentStat[];
  readonly approvals: {
    readonly pending: number;
    readonly approved: number;
    readonly rejected: number;
    readonly answered: number;
  };
  readonly decisions: {
    readonly total: number;
    readonly notify: number;
    readonly ignore: number;
    readonly critical: number;
  };
}

const CLOSED = new Set(["done", "cancelled"]);
const HOUR_MS = 60 * 60 * 1000;

/** Hidden work: soft-deleted and archived rows are not part of any "current" metric. */
function isLive(task: AnalyticsTask): boolean {
  return task.deleted_at === null && task.archived_at === null;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? null)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

export function computeAnalytics(
  tasks: readonly AnalyticsTask[],
  agents: readonly AnalyticsAgent[],
  approvals: readonly AnalyticsApproval[],
  decisions: readonly AnalyticsDecision[],
): AnalyticsReport {
  const agentById = new Map(agents.map((agent) => [agent.id, agent]));

  let open = 0;
  let done = 0;
  let hitl = 0;
  let archived = 0;
  let deleted = 0;
  const durations: number[] = [];

  const perAgent = new Map<string, AgentStat>();
  const bucketFor = (task: AnalyticsTask): AgentStat => {
    const agent = task.assignee_id === null ? undefined : agentById.get(task.assignee_id);
    const id = task.assignee_id;
    const key = id ?? "__unassigned__";
    const existing = perAgent.get(key);
    if (existing !== undefined) return existing;
    const created: AgentStat = {
      id,
      name: agent?.name ?? tr("No assignee"),
      kind: agent?.kind ?? "unassigned",
      open: 0,
      done: 0,
      blocked: 0,
    };
    perAgent.set(key, created);
    return created;
  };

  for (const task of tasks) {
    if (task.archived_at !== null) archived += 1;
    if (task.deleted_at !== null) deleted += 1;

    const live = isLive(task);
    const closed = CLOSED.has(task.status);
    if (live && !closed) open += 1;
    if (live && task.status === "done") done += 1;
    if (live && !closed && task.is_ai_blocker) hitl += 1;

    if (live && task.status === "done" && task.completed_at !== null) {
      const start = Date.parse(task.created_at);
      const end = Date.parse(task.completed_at);
      if (!Number.isNaN(start) && !Number.isNaN(end) && end >= start) {
        durations.push((end - start) / HOUR_MS);
      }
    }

    if (!live) continue;
    const bucket = bucketFor(task);
    // `AgentStat` fields are readonly in the public type; build the mutable accumulator locally.
    const mutable = bucket as { open: number; done: number; blocked: number };
    if (!closed) mutable.open += 1;
    if (task.status === "done") mutable.done += 1;
    if (!closed && task.status === "blocked") mutable.blocked += 1;
  }

  const approvalsSummary = { pending: 0, approved: 0, rejected: 0, answered: 0 };
  for (const approval of approvals) {
    if (approval.decision === "approved") approvalsSummary.approved += 1;
    else if (approval.decision === "rejected") approvalsSummary.rejected += 1;
    else if (approval.decision === "answered") approvalsSummary.answered += 1;
    else approvalsSummary.pending += 1;
  }

  // Every `atlas_verdict` value rolls up: `critical` is a verdict too, and an uncounted one made
  // `notify + ignore` never reconcile with `total`.
  const decisionsSummary = { total: decisions.length, notify: 0, ignore: 0, critical: 0 };
  for (const decision of decisions) {
    if (decision.verdict === "notify") decisionsSummary.notify += 1;
    else if (decision.verdict === "ignore") decisionsSummary.ignore += 1;
    else if (decision.verdict === "critical") decisionsSummary.critical += 1;
  }

  const agentsOut = [...perAgent.values()].sort(
    (a, b) => b.open - a.open || a.name.localeCompare(b.name, langTag()),
  );

  return {
    totals: { open, done, hitl, archived, deleted },
    cycle: { count: durations.length, medianHours: median(durations) },
    agents: agentsOut,
    approvals: approvalsSummary,
    decisions: decisionsSummary,
  };
}
