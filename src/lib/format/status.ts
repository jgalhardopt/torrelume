/**
 * One table from every status the UI shows to its label and its tone.
 * `StatusPill` (`@/components/ui`) paints it; anything else that needs the same word or colour
 * (a row's `data-*`, a tooltip, a count) reads it from here too.
 *
 * Tones are the brand's meanings and nothing else (docs/03, CLAUDE.md):
 *   teal       — flowing, healthy, done, active
 *   orange     — waiting on the owner, agent working, needs attention soon
 *   terracotta — urgency: blocked, critical, no heartbeat
 *   muted      — neutral or finished-without-success (to do, cancelled, revoked, expired)
 */
import type { Enums } from "@/lib/db/types";

import {
  AGENT_WORK_STATE_LABEL,
  API_KEY_STATE_LABEL,
  APPROVAL_DECISION_LABEL,
  ATLAS_VERDICT_LABEL,
  MANDATE_STATUS_LABEL,
  PROJECT_STATUS_LABEL,
  SENTINEL_SEVERITY_LABEL,
  INVITE_STATUS_LABEL,
  SERVICE_STATE_LABEL,
  SHARE_LINK_STATE_LABEL,
  TASK_STATUS_LABEL,
  humanizeEnum,
  type AgentWorkState,
  type ApiKeyState,
  type InviteStatus,
  type ProjectStatus,
  type ServiceState,
  type ShareLinkState,
} from "./labels";

export type StatusTone = "teal" | "orange" | "terracotta" | "muted";

/** Every status family the pill knows, and the values each one takes. */
export interface StatusKinds {
  task: Enums<"task_status">;
  approval: Enums<"approval_decision">;
  key: ApiKeyState;
  mandate: Enums<"mandate_status">;
  agent: AgentWorkState;
  service: ServiceState;
  project: ProjectStatus;
  share: ShareLinkState;
  severity: Enums<"sentinel_severity">;
  verdict: Enums<"atlas_verdict">;
  /** A calendar event's invitation mail. */
  invite: InviteStatus;
}

export type StatusKind = keyof StatusKinds;

export interface StatusMeta {
  readonly label: string;
  readonly tone: StatusTone;
  /** Struck through: cancelled work (the label alone already says it; this is the shape cue). */
  readonly struck?: boolean;
}

type Table<K extends StatusKind> = Readonly<Record<StatusKinds[K], StatusMeta>>;

function table<K extends StatusKind>(
  labels: Readonly<Record<StatusKinds[K], string>>,
  tones: Readonly<Record<StatusKinds[K], StatusTone>>,
  struck: readonly StatusKinds[K][] = [],
): Table<K> {
  const out = {} as Record<StatusKinds[K], StatusMeta>;
  for (const key of Object.keys(labels) as StatusKinds[K][]) {
    out[key] = struck.includes(key)
      ? { label: labels[key], tone: tones[key], struck: true }
      : { label: labels[key], tone: tones[key] };
  }
  return out;
}

export const STATUS_META: { readonly [K in StatusKind]: Table<K> } = {
  task: table<"task">(
    TASK_STATUS_LABEL,
    {
      inbox: "muted",
      todo: "muted",
      in_progress: "teal",
      blocked: "terracotta",
      review: "orange",
      done: "teal",
      cancelled: "muted",
    },
    ["cancelled"],
  ),
  approval: table<"approval">(APPROVAL_DECISION_LABEL, {
    pending: "orange",
    approved: "teal",
    rejected: "muted",
    answered: "teal",
  }),
  key: table<"key">(API_KEY_STATE_LABEL, {
    active: "teal",
    suspended: "orange",
    revoked: "muted",
  }),
  mandate: table<"mandate">(MANDATE_STATUS_LABEL, {
    active: "teal",
    paused: "orange",
    revoked: "muted",
    expired: "muted",
  }),
  agent: table<"agent">(
    AGENT_WORK_STATE_LABEL,
    {
      queued: "orange",
      working: "orange",
      blocked: "terracotta",
      done: "teal",
      cancelled: "muted",
      review: "orange",
    },
    ["cancelled"],
  ),
  service: table<"service">(SERVICE_STATE_LABEL, { ok: "teal", stale: "terracotta" }),
  project: table<"project">(PROJECT_STATUS_LABEL, {
    active: "teal",
    paused: "muted",
    archived: "muted",
  }),
  share: table<"share">(SHARE_LINK_STATE_LABEL, {
    active: "teal",
    revoked: "muted",
    expired: "muted",
  }),
  severity: table<"severity">(SENTINEL_SEVERITY_LABEL, {
    critical: "terracotta",
    alert: "orange",
    digest: "muted",
  }),
  verdict: table<"verdict">(ATLAS_VERDICT_LABEL, {
    critical: "terracotta",
    notify: "orange",
    ignore: "muted",
  }),
  // Sent flows; on its way or failed needs the owner (Resend), as the owner's spec asks: terracotta.
  invite: table<"invite">(INVITE_STATUS_LABEL, {
    sent: "teal",
    pending: "terracotta",
    failed: "terracotta",
  }),
};

/**
 * The label and tone of one status. An unknown value (a new enum the table has not learnt)
 * comes back humanised and muted rather than raw or as a crash.
 */
export function statusMeta<K extends StatusKind>(kind: K, status: StatusKinds[K]): StatusMeta {
  const known = (STATUS_META[kind] as Readonly<Record<string, StatusMeta>>)[status];
  if (known !== undefined) return known;
  return { label: humanizeEnum(String(status)), tone: "muted" };
}

/** Shorthand for the word alone: `statusLabel("task", "done")` → "Done". */
export function statusLabel<K extends StatusKind>(kind: K, status: StatusKinds[K]): string {
  return statusMeta(kind, status).label;
}
