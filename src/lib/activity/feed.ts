/**
 * The activity feed's pure core.
 *
 * `task_events` is the append-only audit trail every write already leaves behind, but until now it
 * was only visible per-task in the slide-over. These helpers flatten a page of events with the
 * task/project names the feed shows, so the React page stays a thin read and the mapping is
 * testable without Supabase.
 */
import { tr } from "@/i18n/pages";
import type { Json } from "@/lib/db/types";
// The module, not `@/lib/format`: its labels import this file (`activityLabel`).
import { dayKey, formatDay } from "@/lib/format/datetime";
import { STATUS_LABEL } from "@/lib/tasks/labels";
import type { TaskRow } from "@/lib/tasks/sort";

export interface FeedEvent {
  readonly id: number;
  readonly task_id: string;
  readonly type: string;
  readonly actor: string;
  readonly payload: Json;
  readonly created_at: string;
}

export interface FeedTask {
  readonly id: string;
  readonly title: string;
  readonly project_id: string | null;
}

export interface FeedProject {
  readonly id: string;
  readonly name: string;
}

export interface FeedItem {
  readonly id: number;
  readonly type: string;
  readonly actor: string;
  readonly created_at: string;
  readonly task_id: string;
  readonly task_title: string | null;
  readonly project_id: string | null;
  readonly project_name: string | null;
  readonly detail: string | null;
  /**
   * The agent's own name ("Hermes Ops") when the actor is an agent the
   * agents table knows (`agent:<slug>`, `hermes:<profile>`), so one worker is not spelled three
   * ways across the app. `null` otherwise: `actorLabel` words the actor.
   */
  readonly actor_name: string | null;
}

export interface FeedAgent {
  readonly slug: string;
  readonly name: string;
  readonly hermes_profile: string | null;
  /** The person behind a `person:<profile id>` actor. */
  readonly profile_id?: string | null;
}

/** The agents-table name behind an `agent:<slug>`, `hermes:<profile>` or `person:<id>` actor, if any. */
export function agentNameFor(actor: string, agents: readonly FeedAgent[]): string | null {
  const value = actor.trim();
  const lower = value.toLowerCase();
  if (lower.startsWith("person:")) {
    const profile = value.slice(7);
    return agents.find((agent) => agent.profile_id === profile)?.name ?? null;
  }
  if (lower.startsWith("agent:")) {
    const slug = value.slice(6).trim();
    return agents.find((agent) => agent.slug === slug)?.name ?? null;
  }
  if (lower.startsWith("hermes:")) {
    const profile = value.slice(7).trim();
    return (
      agents.find((agent) => agent.hermes_profile === profile || agent.slug === profile)?.name ??
      null
    );
  }
  return null;
}

const LABEL: Record<string, string> = {
  created: tr("created the task"),
  update: tr("updated"),
  status: tr("changed the status"),
  comment: tr("commented"),
  "approval.decided": tr("decided an approval"),
  deleted: tr("deleted"),
  restored: tr("restored"),
  archived: tr("archived"),
  unarchived: tr("unarchived"),
  "guest.completed": tr("completed (guest)"),
  "guest.note": tr("commented (guest)"),
};

/**
 * The verb for a `task_events.type`, or `null` for a type this table does not know. Not "the label
 * differs from the type": in English "deleted" is both.
 */
export function activityVerb(type: string): string | null {
  return Object.hasOwn(LABEL, type) ? (LABEL[type] ?? null) : null;
}

/** The verb for a `task_events.type`, falling back to the raw value. */
export function activityLabel(type: string): string {
  return activityVerb(type) ?? type;
}

/* -------------------------------------------------------------------------- */
/* Keyset pagination cursor                                                   */
/* -------------------------------------------------------------------------- */

export type FeedCursor = {
  readonly created_at: string;
  readonly id: number;
};

/**
 * The two fields the feed orders by, newest first. One opaque string in the URL
 * (`?before=<cursor>`); created_at never contains an underscore, so it doubles as the separator.
 */
export function buildCursor(item: FeedCursor): string {
  return `${item.created_at}_${item.id}`;
}

/** Rejects anything that is not a well-formed cursor, so a crafted URL falls back to the top. */
export function parseCursor(raw: string | undefined): FeedCursor | null {
  if (raw === undefined) return null;
  const separator = raw.lastIndexOf("_");
  if (separator <= 0) return null;
  const created_at = raw.slice(0, separator);
  const id = Number(raw.slice(separator + 1));
  if (!Number.isInteger(id) || id <= 0) return null;
  if (Number.isNaN(Date.parse(created_at))) return null;
  return { created_at, id };
}

/**
 * A PostgREST `.or` filter for everything strictly older than the cursor, tie-broken on `id` so
 * events sharing a timestamp never fall through the page boundary.
 */
export function cursorFilter(cursor: FeedCursor): string {
  return `created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id})`;
}

/* -------------------------------------------------------------------------- */
/* Duplicate status rows                                                      */
/* -------------------------------------------------------------------------- */

/**
 * One status change left up to three `status` rows behind: the DB trigger's `system` row
 * (`{from,to}`) plus one or two UI `admin` rows (`{via:ui,status}`) inside the same second
 * (observed triple: `task_events` 149/150/151). The raw audit trail stays intact; the *feed*
 * keeps one row per state change, preferring the row that names the actor. Five seconds is well
 * inside "one gesture" and far from a deliberate second change.
 */
export const FEED_DEDUPE_WINDOW_MS = 5000;

function eventTime(event: FeedEvent): number {
  return Date.parse(event.created_at);
}

/** The resulting status of a change: trigger rows carry `to`, UI rows carry `status`. */
function statusOf(event: FeedEvent): string | null {
  const payload = event.payload;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  if (typeof record["to"] === "string") return record["to"];
  if (typeof record["status"] === "string") return record["status"];
  return null;
}

/**
 * True when `event` repeats `existing`: same task and type, inside the window, and the *same
 * resulting status*. A `todo → in_progress → done` burst has different statuses and keeps every
 * row; two rows with no readable status are never merged.
 */
function isDuplicateStatus(existing: FeedEvent, event: FeedEvent): boolean {
  if (existing.type !== "status" || event.type !== "status") return false;
  const from = statusOf(existing);
  const to = statusOf(event);
  if (from === null || to === null || from !== to) return false;
  const gap = Math.abs(eventTime(existing) - eventTime(event));
  return Number.isFinite(gap) && gap <= FEED_DEDUPE_WINDOW_MS;
}

/** Keep the row that names the actor: `admin` (or any non-`system` actor) beats the trigger. */
function collapseTriggerTwins(events: readonly FeedEvent[]): FeedEvent[] {
  const kept: FeedEvent[] = [];
  const latestIndexByKey = new Map<string, number>();

  for (const event of events) {
    const key = `${event.task_id}:${event.type}`;
    const index = latestIndexByKey.get(key);
    const existing = index === undefined ? undefined : kept[index];

    if (existing !== undefined && isDuplicateStatus(existing, event)) {
      if (existing.actor === "system" && event.actor !== "system") kept[index!] = event;
      continue;
    }

    latestIndexByKey.set(key, kept.length);
    kept.push(event);
  }

  return kept;
}

/** Names for the task fields an `update` event lists (no raw column names). */
const FIELD_LABEL: Record<string, string> = {
  title: tr("title"),
  description: tr("description"),
  description_md: tr("description"),
  status: tr("status"),
  priority: tr("priority"),
  deadline_at: tr("deadline"),
  due_at: tr("deadline"),
  assignee_type: tr("assignee"),
  assignee_id: tr("assignee"),
  project_id: tr("project"),
  tags: tr("tags"),
  context_md: tr("context"),
  result_md: tr("result"),
  is_hitl: tr("human approval"),
};

const DECISION_LABEL: Record<string, string> = {
  pending: tr("Pending"),
  approved: tr("Approved"),
  rejected: tr("Rejected"),
  answered: tr("Answered"),
};

/** "deadline_at" -> "deadline"; an unknown column is spaced out, never printed with underscores. */
function fieldLabel(field: unknown): string {
  const key = String(field);
  return FIELD_LABEL[key] ?? key.replace(/_/g, " ");
}

/** The most useful short excerpt a payload can offer, or `null`. */
function detailFromPayload(payload: Json): string | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;

  if (typeof record["note_md"] === "string" && record["note_md"].trim().length > 0) {
    return record["note_md"].trim().slice(0, 180);
  }
  if (typeof record["status"] === "string") {
    return STATUS_LABEL[record["status"] as TaskRow["status"]] ?? record["status"];
  }
  if (typeof record["decision"] === "string") {
    return DECISION_LABEL[record["decision"]] ?? record["decision"];
  }
  if (Array.isArray(record["fields"]) && record["fields"].length > 0) {
    return record["fields"].map(fieldLabel).join(", ");
  }
  return null;
}

/** The instance's calendar day as `YYYY-MM-DD`: the key the feed is grouped by. */
export function localDayKey(value: string | number | Date): string {
  return dayKey(value) ?? "";
}

/** The calendar day before a `YYYY-MM-DD` key: date arithmetic on the key, not on instants. */
export function previousDayKey(key: string): string {
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1));
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/**
 * "Today", "Yesterday", else "13 Nov 2026": the heading of one day of the feed, on the Activity
 * page and in the Control room's Activity block. "Yesterday" is the calendar day
 * before today, not "now − 24 h": the Sunday of the March change is 23 hours long, so between 00:00 and
 * 00:59 on the Monday "now − 24 h" landed on Saturday.
 */
export function dayHeading(key: string, now: Date): string {
  const today = localDayKey(now);
  if (key === today) return tr("Today");
  if (key === previousDayKey(today)) return tr("Yesterday");
  return formatDay(key);
}

export interface FeedDay {
  readonly key: string;
  readonly items: readonly FeedItem[];
}

/** Consecutive items sharing a local day, newest first (the feed is already ordered). */
export function groupByDay(items: readonly FeedItem[]): FeedDay[] {
  const days: { key: string; items: FeedItem[] }[] = [];
  for (const item of items) {
    const key = localDayKey(item.created_at);
    const current = days[days.length - 1];
    if (current !== undefined && current.key === key) current.items.push(item);
    else days.push({ key, items: [item] });
  }
  return days;
}

/** Flatten events newest-first with the task/project names the feed shows. */
export function buildFeed(
  events: readonly FeedEvent[],
  tasks: readonly FeedTask[],
  projects: readonly FeedProject[],
  agents: readonly FeedAgent[] = [],
): FeedItem[] {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const projectById = new Map(projects.map((project) => [project.id, project]));

  return collapseTriggerTwins(events).map((event) => {
    const task = taskById.get(event.task_id);
    const projectId = task?.project_id ?? null;
    return {
      id: event.id,
      type: event.type,
      actor: event.actor,
      created_at: event.created_at,
      task_id: event.task_id,
      task_title: task?.title ?? null,
      project_id: projectId,
      project_name: projectId === null ? null : (projectById.get(projectId)?.name ?? null),
      detail: detailFromPayload(event.payload),
      actor_name: agentNameFor(event.actor, agents),
    };
  });
}
