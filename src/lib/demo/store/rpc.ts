/** The database functions the demo answers, written from their SQL in `supabase/migrations`. */
import { StoreError, type Json, type Row } from "./types";
import type { SupportedRpc } from "./schema";
import type { Sandbox } from "./sandbox";
import type { RowSource } from "./query";
import { parseFilter } from "./parse";
import type { PersonRules } from "./rules";
import { insertRows, updateRows } from "./write";
import { timestampText } from "./values";
import type { Work } from "./work";

export type RpcContext = {
  /** What the caller reads. */
  readonly source: RowSource;
  /** Every row, for the functions that run with their owner's rights. */
  readonly all: RowSource;
  /** The colleague the visitor chose to see as; nobody when the caller is the owner. */
  readonly rules?: PersonRules;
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

/* ---------------------------------------- people (ADR-0032) ---------------------------------------- */

const forbidden = (message: string): StoreError => new StoreError(403, "42501", message);

/** `agent_names`: who a task can be given to, without the rest of `agents`. */
const agentNames = (_args: Args, context: RpcContext): Json =>
  context.all("agents").map((row) => ({
    id: row.id ?? null,
    name: row.name ?? null,
    kind: row.kind ?? null,
    active: row.active ?? null,
    profile_id: row.profile_id ?? null,
  }));

const EVENT_FIELDS = new Set([
  "title",
  "description_md",
  "status",
  "priority",
  "deadline_at",
  "assignee_id",
  "assignee_type",
  "parent_task_id",
  "sort_order",
]);

/** `person_task_event`: a comment, or a line of history, in the name of whoever is signed in. */
function personTaskEvent(args: Args, context: RpcContext): Json {
  const { rules } = context;
  const taskId = args.p_task_id ?? null;
  if (rules === undefined || taskId === null || !rules.tasks("write").has(taskId)) {
    throw forbidden("task not found");
  }
  if (rules.agentHolds(taskId)) {
    throw forbidden("agent_holds_task: an agent is working on it or waiting for an answer");
  }
  const sent = args.p_payload;
  const given: Readonly<Record<string, Json>> =
    typeof sent === "object" && sent !== null && !Array.isArray(sent) ? sent : {};
  const list = (name: string): Json[] => (Array.isArray(given[name]) ? given[name] : []);
  let payload: Record<string, Json>;
  switch (args.p_type) {
    case "comment": {
      const note = typeof given.note_md === "string" ? given.note_md.trim() : "";
      if (note.length < 1 || note.length > 10_000) {
        throw new StoreError(400, "22023", "a comment has 1 to 10000 characters");
      }
      payload = { note_md: note };
      break;
    }
    case "created":
      payload = {};
      break;
    case "update":
      payload = {
        fields: [...new Set(list("fields").map(String))]
          .filter((name) => EVENT_FIELDS.has(name))
          .sort(),
      };
      break;
    // "deleted" and "restored" are written by the database when a task goes to the bin or comes back (`write.ts`).
    default:
      throw new StoreError(400, "22023", "event type not allowed");
  }
  // Written by the function, not by the person: nobody writes history directly.
  insertRows(
    context.sandbox(),
    "task_events",
    [
      {
        task_id: taskId,
        type: args.p_type,
        actor: rules.actor,
        payload: { ...payload, via: "ui" },
      },
    ],
    {},
    context.now,
    context.work,
  );
  rules.forget();
  return null;
}

/**
 * `person_new_contact`: the card, its addresses and its place in the project, with the caller's own
 * rights, or nothing at all: an address that another card already has undoes the card too.
 */
function personNewContact(args: Args, context: RpcContext): Json {
  const { rules, now, work } = context;
  const sandbox = context.sandbox();
  const add = (table: string, rows: readonly Record<string, Json>[]): readonly Row[] => {
    const written = insertRows(sandbox, table, rows, {}, now, work, rules);
    rules?.forget();
    return written;
  };
  const texts = (value: Json | undefined): string[] =>
    Array.isArray(value) ? value.map(String) : [];
  const projectId = text(args, "p_project_id");
  try {
    return sandbox.atomically(() => {
      const [contact] = add("contacts", [
        {
          name: text(args, "p_name"),
          job_title: args.p_job_title ?? null,
          phones: texts(args.p_phones),
        },
      ]);
      const id = (contact?.id ?? null) as Json;
      const emails = texts(args.p_emails);
      if (emails.length > 0) {
        add(
          "contact_emails",
          emails.map((email, index) => ({ email, contact_id: id, is_primary: index === 0 })),
        );
      }
      const primary = args.p_is_primary === true;
      if (primary) {
        updateRows(
          sandbox,
          "project_contacts",
          [parseFilter("project_id", `eq.${projectId}`), parseFilter("is_primary", "is.true")],
          { is_primary: false },
          now,
          work,
          rules,
        );
        rules?.forget();
      }
      add("project_contacts", [
        { project_id: projectId, contact_id: id, role: args.p_role ?? null, is_primary: primary },
      ]);
      return id;
    });
  } finally {
    // Whether it went through or was undone, what the rules worked out on the way no longer holds.
    rules?.forget();
  }
}

const HANDLERS: Readonly<Record<SupportedRpc, (args: Args, context: RpcContext) => Json>> = {
  agent_names: agentNames,
  // The owner may write every task; `may_write_task` asks only for the others.
  may_write_task: (args, { rules }) => rules?.mayWriteTask(args.p_task_id ?? null) ?? true,
  // Nothing for the owner, who needs no grant.
  my_access: (_args, { rules }) => (rules?.access() ?? []) as Json,
  person_new_contact: personNewContact,
  person_task_event: personTaskEvent,
  atlas_call_voice_stopped: () => false,
  decide_approval: decideApproval,
  // Not a password: the fake mail server (`../imap.ts`) takes any, and no real one is reachable.
  mail_account_password: () => "demo",
  sentinel_event_resolve: resolveEvent,
  sentinela_overview: overview,
};

export const runRpc = (name: SupportedRpc, args: Args, context: RpcContext): Json =>
  HANDLERS[name](args, context);
