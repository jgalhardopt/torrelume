/**
 * The briefing Atlas reads (docs/02 §4: "Open HITL approvals, urgent
 * tasks, tasks due < 48 h, `notify` decisions since last briefing, per-project
 * pending counts").
 *
 * `buildBriefing` is pure — rows in, JSON out — so the content can be tested
 * with fixtures and a frozen `now`. The service does the IO around it: it loads
 * the rows and marks the `notify` decisions as delivered afterwards.
 *
 * Three additions on top of the frozen `briefingResponseSchema`, all additive so
 * an older consumer keeps working:
 *   • `overdue` / `due_today` — two lists rather than one, because Atlas needs
 *     the distinction to say something useful out loud.
 *   • `text_pt` — a ≤ 600 char pt-PT summary suitable for text-to-speech.
 *   • `sentinela` (ADR-0021 D5) — API spend yesterday and this month against the caps,
 *     the latest subscription window sample, refused attempts, mandates expiring, open sentinel
 *     events. `null` when the sentinel tables are not there (a database without those migrations)
 *     or the read failed; its one-sentence summary ends `text_pt`.
 *   • `agenda_today` (ADR-0023 amendment) — today's calendar events in
 *     the instance's zone, cancelled ones left out, all-day first then by start, at most 20
 *     (`src/lib/calendar/briefing.ts`). `null` when the calendar could not be read; `events: []`
 *     when the day is empty. `text_pt` does not mention it (its meaning is unchanged): Atlas renders
 *     the section itself (`torrelume briefing`).
 *   • `seguimentos` (ADR-0027 A3) — open next steps due today or overdue, and clients on
 *     active projects with no conversation for 14 days (`src/lib/crm/seguimentos.ts`). `null` when
 *     unreadable or when the key lacks `contacts:read`. `text_pt` does not mention it either.
 *   • `mail_digest` (ADR-0026 D3, A4) — the latest scheduled mail digest (counts per
 *     account, top senders, the newest few by sender and subject). `null` unless the caller is
 *     Atlas's live mail key, or when no digest ran or the read failed
 *     (`src/lib/mail/digest-briefing.ts`). `text_pt` does not mention it either.
 */
import { tr } from "@/i18n/agents";
import { timeZone } from "@/i18n/config";
import { z } from "zod";

import { agendaTodaySectionSchema, type AgendaTodaySection } from "@/lib/calendar/briefing";
import { localDate } from "@/lib/calendar/time";
import { mailDigestSectionSchema, type MailDigestSection } from "@/lib/mail/digest-briefing";
import {
  briefingResponseSchema,
  taskSummarySchema,
  type Approval,
  type TaskSummary,
} from "@/lib/contracts";
import {
  sentinelaSectionSchema,
  sentinelaTextPt,
  type SentinelaSection,
} from "@/lib/sentinel/briefing";
import { seguimentosSectionSchema, type SeguimentosSection } from "@/lib/crm/seguimentos";
import { sortByAbsoluteUrgency } from "@/lib/tasks/sort";

import { summaryContextOf, toApproval, toProjectRef, toTaskSummary } from "./mappers";
import type {
  AgentRef,
  AgentTaskRow,
  ApprovalRow,
  AtlasNotification,
  ProjectWithCounts,
} from "./repository";

/** docs/02 §4 — "tasks due < 48 h". */
export const DUE_SOON_HOURS = 48;
export const DUE_SOON_MS = DUE_SOON_HOURS * 60 * 60 * 1000;

/** Atlas speaks the briefing; anything longer stops being a summary. */
export const TEXT_PT_MAX = 600;

export const agentBriefingSchema = briefingResponseSchema.extend({
  /** Open tasks whose deadline is already in the past. */
  overdue: z.array(taskSummarySchema),
  /** Open tasks due later today (the owner's calendar day); a subset of `due_soon`. */
  due_today: z.array(taskSummarySchema),
  /** pt-PT one-paragraph summary for Atlas to read aloud. */
  text_pt: z.string().max(TEXT_PT_MAX),
  /** The Sentinela section; null when unavailable. */
  sentinela: sentinelaSectionSchema.nullable(),
  /** Today's agenda; null when the calendar could not be read. */
  agenda_today: agendaTodaySectionSchema.nullable(),
  /** "Seguimentos"; null when unreadable or the key lacks `contacts:read`. */
  seguimentos: seguimentosSectionSchema.nullable(),
  /** The latest mail digest; null unless the caller is Atlas's mail key. */
  mail_digest: mailDigestSectionSchema.nullable(),
});

export type AgentBriefing = z.infer<typeof agentBriefingSchema>;

export interface BriefingInput {
  now: Date;
  agents: readonly AgentRef[];
  /** With their open-task counts, which come from SQL, not from `openTasks`. */
  projects: readonly ProjectWithCounts[];
  /** Open tasks: the most urgent, and everything due soon or overdue. */
  openTasks: readonly AgentTaskRow[];
  pendingApprovals: readonly ApprovalRow[];
  /** The tasks the pending approvals hang off (they may be closed already). */
  approvalTasks: readonly AgentTaskRow[];
  /** `atlas_decisions` with verdict `notify` and `notified_at is null`. */
  notifications: readonly AtlasNotification[];
  /** The Sentinela section, already built; absent or null = not available. */
  sentinela?: SentinelaSection | null;
  /** Today's agenda, already built; absent or null = not available. */
  agendaToday?: AgendaTodaySection | null;
  /** The Seguimentos section, already built; absent or null = not available. */
  seguimentos?: SeguimentosSection | null;
  /** The mail digest section, already built for this key; absent or null = none. */
  mailDigest?: MailDigestSection | null;
}

export function buildBriefing(input: BriefingInput): AgentBriefing {
  const context = summaryContextOf(input.agents, input.projects);
  const nowMs = input.now.getTime();
  // "Today" is the owner's day, not UTC's.
  const zone = timeZone();
  const today = localDate(input.now, zone);
  const summarise = (tasks: readonly AgentTaskRow[]): TaskSummary[] =>
    sortByAbsoluteUrgency(tasks).map((task) => toTaskSummary(task, context));

  const open = sortByAbsoluteUrgency(input.openTasks);
  const openById = new Map(open.map((task) => [task.id, task]));

  /* Approvals: pending rows whose task is still open, in urgency order. A
     decided or closed task is not something the owner has to answer any more. */
  const approvalTaskById = new Map(input.approvalTasks.map((task) => [task.id, task]));
  const approvalsByTaskId = new Map<string, ApprovalRow[]>();
  for (const approval of input.pendingApprovals) {
    if (!openById.has(approval.task_id)) continue;
    const bucket = approvalsByTaskId.get(approval.task_id);
    if (bucket) bucket.push(approval);
    else approvalsByTaskId.set(approval.task_id, [approval]);
  }
  const blockedTasks = [...approvalsByTaskId.keys()].flatMap((id) => {
    const task = openById.get(id) ?? approvalTaskById.get(id);
    return task ? [task] : [];
  });
  const approvals: (Approval & { task: TaskSummary })[] = [];
  for (const task of sortByAbsoluteUrgency(blockedTasks)) {
    const summary = toTaskSummary(task, context);
    for (const approval of approvalsByTaskId.get(task.id) ?? []) {
      approvals.push({ ...toApproval(approval), task: summary });
    }
  }

  /* Deadlines. `due_soon` is the contract's "< 48 h" window and starts at now;
     anything already past sits in `overdue` instead. */
  const withDeadline = open.filter(
    (task): task is AgentTaskRow & { deadline_at: string } => task.deadline_at !== null,
  );
  const overdue = withDeadline.filter((task) => new Date(task.deadline_at).getTime() < nowMs);
  const dueSoon = withDeadline.filter((task) => {
    const at = new Date(task.deadline_at).getTime();
    return at >= nowMs && at - nowMs <= DUE_SOON_MS;
  });
  const dueToday = dueSoon.filter((task) => localDate(new Date(task.deadline_at), zone) === today);

  /* Per-project pending / HITL counts, busiest first. Unfiled inbox tasks have
     no project ref to report under, so they are not counted here. */
  const projects = input.projects
    .filter((project) => project.pending_count > 0)
    .map((project) => ({
      ...toProjectRef(project),
      pending: project.pending_count,
      hitl: project.hitl_count,
    }))
    .sort((a, b) => b.hitl - a.hitl || b.pending - a.pending || a.slug.localeCompare(b.slug));

  const notifications = input.notifications.map((notification) => ({
    decision_id: notification.id,
    task_id: notification.task_id,
    verdict: notification.verdict,
    summary: notification.summary,
    action: notification.action,
    // A triage summary is made from the task's words, so they are a colleague's too.
    colleague_text: (notification.task?.edited_by ?? null) !== null,
    created_at: notification.created_at,
  }));

  const urgentTasks = summarise(open.filter((task) => task.priority === "urgent"));
  const sentinela = input.sentinela ?? null;
  const briefing: Omit<AgentBriefing, "text_pt"> = {
    generated_at: input.now.toISOString(),
    approvals,
    urgent_tasks: urgentTasks,
    due_soon: summarise(dueSoon),
    overdue: summarise(overdue),
    due_today: summarise(dueToday),
    notifications,
    projects,
    sentinela,
    agenda_today: input.agendaToday ?? null,
    seguimentos: input.seguimentos ?? null,
    mail_digest: input.mailDigest ?? null,
  };

  const text = sentinela
    ? `${buildTextPt(briefing)} ${sentinelaTextPt(sentinela)}`
    : buildTextPt(briefing);
  return {
    ...briefing,
    text_pt: text.length <= TEXT_PT_MAX ? text : `${text.slice(0, TEXT_PT_MAX - 1)}…`,
  };
}

/* -------------------------------------------------------------------------- */
/* pt-PT summary                                                              */
/* -------------------------------------------------------------------------- */

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Quotes a title for speech and keeps the sentence short. */
function quote(title: string, max = 70): string {
  const flat = title.trim().replace(/\s+/g, " ");
  return `«${flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`}»`;
}

export function buildTextPt(briefing: Omit<AgentBriefing, "text_pt">): string {
  const parts: string[] = [];
  if (briefing.approvals.length > 0) {
    parts.push(plural(briefing.approvals.length, tr("pending approval"), tr("pending approvals")));
  }
  if (briefing.urgent_tasks.length > 0) {
    parts.push(plural(briefing.urgent_tasks.length, tr("urgent task"), tr("urgent tasks")));
  }
  if (briefing.overdue.length > 0) {
    parts.push(tr("{count} overdue", { count: briefing.overdue.length }));
  }
  if (briefing.due_today.length > 0) {
    parts.push(tr("{count} due today", { count: briefing.due_today.length }));
  }
  const laterSoon = briefing.due_soon.length - briefing.due_today.length;
  if (laterSoon > 0) {
    parts.push(tr("{laterSoon} in the next 48 hours", { laterSoon }));
  }
  if (briefing.notifications.length > 0) {
    parts.push(plural(briefing.notifications.length, tr("Atlas alert"), tr("Atlas alerts")));
  }

  if (parts.length === 0) {
    return tr("All clear: no pending approvals, urgent tasks or deadlines in the next 48 hours.");
  }

  const sentences = [tr("{app} summary: {value}.", { value: parts.join(", ") })];

  const first =
    briefing.approvals[0]?.task ??
    briefing.urgent_tasks[0] ??
    briefing.overdue[0] ??
    briefing.due_today[0] ??
    briefing.due_soon[0];
  if (first) {
    const project = first.project
      ? tr(" in project {name}", { name: first.project.name })
      : tr(" in the inbox");
    const title = quote(first.title);
    sentences.push(
      first.colleague_text
        ? tr("First{project}, in a colleague's words: {title}.", { project, title })
        : tr("First{project}: {title}.", { project, title }),
    );
  }

  const top = briefing.projects
    .slice(0, 3)
    .map((project) => `${project.name} ${project.pending}`)
    .join(", ");
  if (top) sentences.push(tr("Pending by project: {top}.", { top }));

  const text = sentences.join(" ");
  return text.length <= TEXT_PT_MAX ? text : `${text.slice(0, TEXT_PT_MAX - 1)}…`;
}
