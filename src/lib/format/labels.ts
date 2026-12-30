/**
 * Words for every enum the UI prints, in the instance's language. No raw enum
 * value reaches the screen: not `done`, not `UNASSIGNED`, not `HUMAN`, not `ADMIN`, not a scope
 * id. Labels are sentence case; a caller that needs one inside a sentence lower-cases it
 * (`label.toLocaleLowerCase(langTag())`).
 *
 * The task and phase tables already existed (`@/lib/tasks/labels`, `@/lib/projects/phase`)
 * and are re-used, not copied, so the two can never drift apart. Everything else is new here.
 */
import { langTag, ownerLabel } from "@/i18n/config";
import { tr } from "@/i18n/format";
import { activityVerb } from "@/lib/activity/feed";
import type { ApiScope } from "@/lib/contracts/common";
import type { Enums } from "@/lib/db/types";
import { PHASE_LABEL } from "@/lib/projects/phase";
import { PRIORITY_LABEL, STATUS_LABEL } from "@/lib/tasks/labels";

/** "in_progress" → "In progress": the last resort for a value no table knows yet. */
export function humanizeEnum(value: string): string {
  const words = value.replace(/[_:.-]+/g, " ").trim();
  if (words.length === 0) return "—";
  return words.charAt(0).toLocaleUpperCase(langTag()) + words.slice(1);
}

/** "build" → "Build". */
function sentence(value: string): string {
  return value.charAt(0).toLocaleUpperCase(langTag()) + value.slice(1);
}

function mapValues<K extends string>(
  table: Readonly<Record<K, string>>,
  fn: (value: string) => string,
): Readonly<Record<K, string>> {
  return Object.fromEntries(
    Object.entries(table).map(([key, value]) => [key, fn(value as string)]),
  ) as Record<K, string>;
}

/* -------------------------------------------------------------------------- */
/* Tasks                                                                      */
/* -------------------------------------------------------------------------- */

/** "To do", "In progress", "Done" … (re-used from `@/lib/tasks/labels`). */
export const TASK_STATUS_LABEL: Readonly<Record<Enums<"task_status">, string>> = STATUS_LABEL;

/** "Urgent", "High", "Medium", "Low" (re-used from `@/lib/tasks/labels`). */
export const TASK_PRIORITY_LABEL: Readonly<Record<Enums<"task_priority">, string>> = PRIORITY_LABEL;

/**
 * Who a task is assigned to. `admin` is the one admin, the owner; `ai` is an agent.
 */
export const ASSIGNEE_TYPE_LABEL: Readonly<Record<Enums<"assignee_type">, string>> = {
  admin: ownerLabel(),
  human: tr("Person"),
  ai: tr("Agent"),
  guest: tr("Guest"),
  unassigned: tr("Unassigned"),
};

/** `agents.kind`, plus the "unassigned" row the analytics table adds (`HUMAN` on screen). */
export const AGENT_KIND_LABEL: Readonly<Record<Enums<"agent_kind"> | "unassigned", string>> = {
  human: tr("Person"),
  ai: tr("Agent"),
  unassigned: tr("Unassigned"),
};

/** Where a task came from (`tasks.origin`). */
export const TASK_ORIGIN_LABEL: Readonly<Record<Enums<"task_origin">, string>> = {
  ui: "App",
  webhook: "Webhook",
  hermes: "Hermes",
  atlas: "Atlas",
  share: tr("Guest link"),
  seed: tr("Seed data"),
  mcp: "MCP",
};

/** The AI work state of one task (`aiTaskState` in `AiStateChip`). */
export type AgentWorkState = "queued" | "working" | "blocked" | "done" | "cancelled" | "review";

export const AGENT_WORK_STATE_LABEL: Readonly<Record<AgentWorkState, string>> = {
  queued: tr("Queued"),
  working: tr("In progress"),
  blocked: tr("Blocked"),
  done: tr("Done"),
  cancelled: tr("Canceled"),
  review: tr("In review"),
};

/* -------------------------------------------------------------------------- */
/* Approvals and Atlas                                                        */
/* -------------------------------------------------------------------------- */

export const APPROVAL_DECISION_LABEL: Readonly<Record<Enums<"approval_decision">, string>> = {
  pending: tr("Pending"),
  approved: tr("Approved"),
  rejected: tr("Rejected"),
  answered: tr("Answered"),
};

export const DECIDED_VIA_LABEL: Readonly<Record<Enums<"decided_via">, string>> = {
  web: "Web",
  telegram: "Telegram",
  atlas: "Atlas",
  api: "API",
  voice: tr("Voice (call)"),
};

export const ATLAS_VERDICT_LABEL: Readonly<Record<Enums<"atlas_verdict">, string>> = {
  critical: tr("Critical"),
  notify: tr("Notify"),
  ignore: tr("Ignore"),
};

/* -------------------------------------------------------------------------- */
/* API keys, mandates, the sentinel                                           */
/* -------------------------------------------------------------------------- */

/** API-key scopes (docs/02 §1.2): the column the settings table heads "Scopes" today. */
export const API_SCOPE_LABEL: Readonly<Record<ApiScope, string>> = {
  ingest: tr("Ingest"),
  "agent:read": tr("Agent read"),
  "agent:act": tr("Agent actions"),
  "approvals:decide": tr("Decide approvals"),
  "tasks:any": tr("Any task"),
};

/** An API key's state, derived from `revoked_at` / `suspended_at`. */
export type ApiKeyState = "active" | "suspended" | "revoked";

export const API_KEY_STATE_LABEL: Readonly<Record<ApiKeyState, string>> = {
  active: tr("Active", undefined, "key"),
  suspended: tr("Suspended"),
  revoked: tr("Revoked", undefined, "key"),
};

/** `revoked_at` wins over `suspended_at` (a revoked key is never "only" suspended). */
export function apiKeyState(key: {
  readonly revoked_at: string | null;
  readonly suspended_at?: string | null;
}): ApiKeyState {
  if (key.revoked_at !== null) return "revoked";
  if (key.suspended_at !== null && key.suspended_at !== undefined) return "suspended";
  return "active";
}

/** A global key (no mandate) or a mandate's key. */
export const API_KEY_KIND_LABEL: Readonly<Record<"global" | "mandate", string>> = {
  global: "Global",
  mandate: tr("Mandate"),
};

export const MANDATE_STATUS_LABEL: Readonly<Record<Enums<"mandate_status">, string>> = {
  active: tr("Active"),
  paused: tr("Paused"),
  revoked: tr("Revoked"),
  expired: tr("Expired"),
};

export const MANDATE_ROLE_LABEL: Readonly<Record<Enums<"mandate_role">, string>> = {
  builder: tr("Builder"),
  reviewer: tr("Reviewer"),
  checker: tr("Checker"),
  coordinator: tr("Coordinator"),
  mac_sessions: tr("Mac sessions"),
  ci_claude: "CI Claude",
};

export const MANDATE_CAPABILITY_LABEL: Readonly<Record<Enums<"mandate_capability">, string>> = {
  "project.read": tr("Read projects"),
  "task.read": tr("Read tasks"),
  "task.write": tr("Write tasks"),
  "note.write": tr("Write notes"),
  "report.write": tr("Write reports"),
  "phase.write": tr("Change the phase"),
  "approval.request": tr("Request approvals"),
  "check.report": tr("Report checks"),
  "session.open": tr("Open sessions"),
  "calendar.read": tr("Read the calendar"),
  "calendar.write": tr("Write to the calendar"),
};

export const SENTINEL_SEVERITY_LABEL: Readonly<Record<Enums<"sentinel_severity">, string>> = {
  critical: tr("Critical"),
  alert: tr("Alert"),
  digest: tr("Digest"),
};

export const SENTINEL_ACTION_LABEL: Readonly<Record<Enums<"sentinel_action">, string>> = {
  none: tr("Log only"),
  paused_mandate: tr("Paused the mandate"),
  paused_all: tr("Paused everything (API)"),
  kill_switch: tr("Stop everything"),
};

export const USAGE_OUTCOME_LABEL: Readonly<Record<Enums<"usage_outcome">, string>> = {
  ok: tr("Accepted"),
  refused_budget: tr("Refused: budget"),
  refused_rate: tr("Refused: request limit"),
  refused_mandate: tr("Refused: outside the mandate"),
  refused_paused: tr("Refused: mandate paused"),
  error: tr("Error"),
};

export const USAGE_METER_LABEL: Readonly<Record<Enums<"usage_meter">, string>> = {
  api: "API",
  subscription: tr("Subscription"),
  voice: tr("Voice"),
};

/** A companion service's heartbeat: fresh (under 15 min) or not. */
export type ServiceState = "ok" | "stale";

export const SERVICE_STATE_LABEL: Readonly<Record<ServiceState, string>> = {
  ok: tr("Working"),
  stale: tr("No signal"),
};

/** `calendar_events.invite_status`: the iTIP mail to the owner's address (ADR-0023). */
export type InviteStatus = "pending" | "sent" | "failed";

export const INVITE_STATUS_LABEL: Readonly<Record<InviteStatus, string>> = {
  pending: tr("Sending"),
  sent: tr("Invite sent"),
  failed: tr("Failed"),
};

/* -------------------------------------------------------------------------- */
/* Projects, share links                                                      */
/* -------------------------------------------------------------------------- */

/** `projects.status`. */
export type ProjectStatus = "active" | "paused" | "archived";

export const PROJECT_STATUS_LABEL: Readonly<Record<ProjectStatus, string>> = {
  active: tr("Active"),
  paused: tr("Inactive"),
  archived: tr("Archived"),
};

/** "Idea", "Build" … (sentence case of `@/lib/projects/phase` `PHASE_LABEL`). */
export const PROJECT_PHASE_LABEL: Readonly<Record<Enums<"project_phase">, string>> = mapValues(
  PHASE_LABEL,
  sentence,
);

export type ShareLinkState = "active" | "revoked" | "expired";

export const SHARE_LINK_STATE_LABEL: Readonly<Record<ShareLinkState, string>> = {
  active: tr("Active"),
  revoked: tr("Revoked"),
  expired: tr("Expired"),
};

export const SHARE_SCOPE_LABEL: Readonly<Record<Enums<"share_scope">, string>> = {
  project: tr("Project"),
  task_list: tr("Task list"),
};

/* -------------------------------------------------------------------------- */
/* Activity feed                                                              */
/* -------------------------------------------------------------------------- */

/**
 * A `task_events.type` as a verb ("created the task", "changed the status"), from the feed's own
 * table (`@/lib/activity/feed`). An unknown type reads "recorded an event", its idshown apart:
 * humanising it printed "phase changed" or "weird custom type" as if it were a verb.
 */
export function eventLabel(type: string): string {
  // No raw id in the sentence: the type, when shown, is shown apart as an id
  // (`isKnownEventType`), so the sentence stays readable ("System recorded an event").
  return activityVerb(type) ?? tr("recorded an event");
}

/** Whether `eventLabel` has a verb for this `task_events.type`. */
export function isKnownEventType(type: string): boolean {
  return activityVerb(type) !== null;
}

/**
 * Who did it (`task_events.actor`, `project_phase_history.actor`): `admin` / `owner` → the owner's
 * name, `system` / `seed` → "System", `atlas` → "Atlas", `agent:<slug>` → "Agent <slug>",
 * `hermes:<profile>` → "Hermes <profile>", `guest:<link>` → "Guest". Anything else is a
 * name already (an ingest key's name) and is returned trimmed.
 *
 * An agent keeps its kind in front of its slug, the way a Hermes worker does: the
 * MCP writes `agent:<mandate slug>`, and a mandate that shares the owner's first name would read
 * as the owner. Only the bare admin words do.
 */
export function actorLabel(actor: string | null | undefined): string {
  if (actor === null || actor === undefined) return tr("System");
  const value = actor.trim();
  if (value.length === 0) return tr("System");
  const lower = value.toLowerCase();
  if (lower === "admin" || lower === "owner" || lower === ownerLabel().toLowerCase()) {
    return ownerLabel();
  }
  if (lower === "system" || lower === "seed") return tr("System");
  if (lower === "atlas") return "Atlas";
  if (lower.startsWith("person:")) return tr("A colleague");
  if (lower === "guest" || lower.startsWith("guest:")) return tr("Guest");
  if (lower === "agent" || lower === "agent:") return tr("Agent");
  if (lower.startsWith("agent:")) return tr("Agent {name}", { name: value.slice(6).trim() });
  if (lower.startsWith("hermes:") && value.length > 7) return `Hermes ${value.slice(7)}`;
  return value;
}
