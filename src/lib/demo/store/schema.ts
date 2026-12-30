/**
 * What the generated types do not say about the schema (`supabase/migrations`), for the demo store:
 * which tables a visitor may write, primary keys, unique keys, column defaults and what a delete
 * does to the rows that point at the deleted one.
 *
 * `coverage.test.ts` fails when the app uses a table or a function that is not classified here.
 */
import { timeZone } from "@/i18n/config";
import { FOREIGN_KEYS, TABLES, type ForeignKey } from "./meta.generated";
import type { Json } from "./types";

/**
 * - `sandbox`: read, and written into the visitor's own copy;
 * - `derived`: read only, but the store itself writes it as a side effect (a trigger's row);
 * - `ignored`: read, and a write is accepted and dropped: the app's own bookkeeping, which nobody
 *   asked for and nobody would miss (where the mail rules stopped reading the inbox);
 * - `refused`: read, but a write answers "Not available in the demo": it holds a secret, or it
 *   makes the app reach another service.
 */
export type TableAccess = "sandbox" | "derived" | "ignored" | "refused";

const SANDBOX = [
  // People, departments and what they were given (ADR-0032): the visitor is the owner and may change them.
  "access_grants",
  "approvals",
  "board_projects",
  "boards",
  "calendar_event_contacts",
  "calendar_events",
  "contact_emails",
  "contacts",
  "interaction_contacts",
  "interaction_transcripts",
  "interactions",
  "mail_message_tags",
  "mail_tags",
  "organization_domains",
  "organizations",
  "project_contacts",
  "project_edges",
  "project_links",
  "project_money",
  "project_money_lines",
  "project_notes",
  "project_repos",
  "project_tags",
  "projects",
  "regions",
  "tags",
  "task_events",
  "tasks",
  "team_members",
  "teams",
] as const;

const DERIVED = ["project_phase_history", "project_stats", "sentinel_events"] as const;

const IGNORED = ["mail_rule_cursors"] as const;

const REFUSED = [
  "agent_receipts",
  "agent_sessions",
  "agents",
  "api_keys",
  "app_settings",
  "archive_purge_queue",
  "atlas_call_confirms",
  "atlas_call_handoffs",
  "atlas_calls",
  "atlas_decisions",
  "atlas_money_shown",
  "audit_log",
  "cron_heartbeats",
  "gateway_priced_models",
  "torrelume_bot_messages",
  "torrelume_bot_nonces",
  "torrelume_bot_state",
  "mail_accounts",
  "mail_agent_accounts",
  "mail_digests",
  "mail_grant_uses",
  "mail_grants",
  "mail_outbox",
  "mail_rules",
  "mandate_templates",
  "mandates",
  // An account is made by the auth server, and nobody signs in here: the four people are seeded.
  "profiles",
  "reports",
  "service_heartbeats",
  "share_links",
  "task_attachments",
  "usage_ledger",
] as const;

export const TABLE_ACCESS: ReadonlyMap<string, TableAccess> = new Map<string, TableAccess>([
  ...SANDBOX.map((name) => [name, "sandbox"] as const),
  ...DERIVED.map((name) => [name, "derived"] as const),
  ...IGNORED.map((name) => [name, "ignored"] as const),
  ...REFUSED.map((name) => [name, "refused"] as const),
]);

/** Database functions the store answers (`rpc.ts`). Reads and the two decisions of the demo. */
export const SUPPORTED_RPCS = [
  "agent_names",
  "atlas_call_voice_stopped",
  "decide_approval",
  "mail_account_password",
  "may_write_task",
  "my_access",
  "person_new_contact",
  "person_task_event",
  "sentinel_event_resolve",
  "sentinela_overview",
] as const;
export type SupportedRpc = (typeof SUPPORTED_RPCS)[number];

/** Of these, the ones a person who is not the owner may call: the database gives them nothing else. */
export const PERSON_RPCS: ReadonlySet<SupportedRpc> = new Set([
  "agent_names",
  "may_write_task",
  "my_access",
  "person_new_contact",
  "person_task_event",
]);

/** Functions that need a secret, another service, a machine caller or a scheduler. */
export const REFUSED_RPCS: ReadonlySet<string> = new Set([
  "agent_mcp_session",
  "agent_money_recent",
  "agent_record_subscription_sample",
  "agent_session_event",
  "append_audit",
  "archive_done_tasks",
  "atlas_money_access",
  "atlas_money_read",
  "atlas_money_recent",
  "atlas_money_remember",
  "global_keys_resume",
  "ingest_approval_request",
  "kill_switch",
  "ledger_spend_since",
  "mail_account_set_atlas_access",
  "mail_account_set_password",
  "mail_digest_begin",
  "mail_digest_finish",
  "mail_digest_use",
  "mail_draft_use",
  "mail_grant_bot_decide",
  "mail_grant_bot_issue",
  "mail_grant_close",
  "mail_grant_closing_claim",
  "mail_grant_decide",
  "mail_grant_open",
  "mail_grant_request",
  "mail_grant_use",
  "mail_rules_reorder",
  "mandate_bind_gateway_key",
  "mandate_resume",
  "mandate_rotate_key",
  "mandate_set_budget",
  "mint_mandate_key",
  "person_admit",
  "person_close",
  "reconciler_heartbeat",
  "sentinel_briefing",
]);

const COMPOSITE_KEYS: Readonly<Record<string, readonly string[]>> = {
  agent_receipts: ["mandate_id", "idempotency_key"],
  board_projects: ["board_id", "project_id"],
  calendar_event_contacts: ["event_id", "contact_id"],
  interaction_contacts: ["interaction_id", "contact_id"],
  mail_message_tags: ["account_id", "message_id", "tag_id"],
  project_contacts: ["project_id", "contact_id"],
  project_tags: ["project_id", "tag_id"],
  team_members: ["team_id", "profile_id"],
};
const NAMED_KEYS: Readonly<Record<string, readonly string[]>> = {
  app_settings: ["key"],
  contact_emails: ["email"],
  cron_heartbeats: ["job"],
  gateway_priced_models: ["model"],
  torrelume_bot_messages: ["grant_id"],
  interaction_transcripts: ["interaction_id"],
  mail_agent_accounts: ["account_id"],
  mail_rule_cursors: ["account_id"],
  mandate_templates: ["role"],
  organization_domains: ["domain"],
  project_money: ["project_id"],
  service_heartbeats: ["service"],
};

export const primaryKey = (table: string): readonly string[] =>
  COMPOSITE_KEYS[table] ?? NAMED_KEYS[table] ?? ["id"];

export type UniqueKey = {
  readonly name: string;
  readonly columns: readonly string[];
  /** `lower(btrim(x))` indexes. */
  readonly foldCase?: boolean;
  /** Partial indexes: only rows this accepts are compared. */
  readonly where?: (row: Readonly<Record<string, Json>>) => boolean;
  /** `unique nulls not distinct`: two rows with the same empty columns collide too. */
  readonly nullsCollide?: boolean;
};

/** Unique keys of the writable tables, besides the primary key. A null never collides. */
export const UNIQUE_KEYS: Readonly<Record<string, readonly UniqueKey[]>> = {
  access_grants: [
    {
      name: "access_grants_once",
      columns: ["profile_id", "team_id", "project_id"],
      nullsCollide: true,
    },
  ],
  boards: [{ name: "boards_slug_ci_idx", columns: ["slug"], foldCase: true }],
  calendar_events: [{ name: "calendar_events_uid_key", columns: ["uid"] }],
  contact_emails: [
    {
      name: "contact_emails_one_primary",
      columns: ["contact_id"],
      where: (row) => row.is_primary === true,
    },
  ],
  interactions: [
    {
      name: "interactions_mail_once_per_project",
      columns: ["project_id", "mail_message_id"],
    },
  ],
  mail_tags: [{ name: "mail_tags_name_key", columns: ["name"], foldCase: true }],
  organizations: [{ name: "organizations_name_key", columns: ["name"], foldCase: true }],
  project_contacts: [
    {
      name: "project_contacts_one_primary",
      columns: ["project_id"],
      where: (row) => row.is_primary === true,
    },
  ],
  project_edges: [{ name: "project_edges_unique", columns: ["source_id", "target_id", "kind"] }],
  project_repos: [
    { name: "project_repos_project_id_ordinal_key", columns: ["project_id", "ordinal"] },
  ],
  projects: [{ name: "projects_slug_key", columns: ["slug"] }],
  tags: [
    { name: "tags_slug_key", columns: ["slug"] },
    { name: "tags_name_ci_idx", columns: ["name"], foldCase: true },
  ],
  tasks: [{ name: "tasks_idempotency_key_key", columns: ["idempotency_key"] }],
  teams: [{ name: "teams_name_ci_idx", columns: ["name"], foldCase: true }],
};

/** Column defaults of the writable tables; `id`, `created_at` and `updated_at` are filled for all. */
export const DEFAULTS: Readonly<Record<string, Readonly<Record<string, Json>>>> = {
  access_grants: {
    lead: false,
    work: "none",
    docs: "none",
    clients: "none",
    money: "none",
    preset: "custom",
  },
  approvals: { options: ["approve", "reject"], decision: "pending" },
  board_projects: { style: {} },
  boards: { colour: "teal", status: "active", image_opacity: 0.35 },
  calendar_events: {
    sequence: 0,
    all_day: false,
    timezone: timeZone(), // the app always sends one; the column's own default is one fixed zone
    status: "scheduled",
    invite_status: "pending",
  },
  contact_emails: { is_primary: false },
  contacts: { phones: [], tags: [], created_by: "owner" },
  interactions: { source: "text" },
  organizations: { kind: "client", tags: [], created_by: "owner" },
  project_contacts: { role: "cliente", is_primary: false },
  project_edges: { kind: "relates_to", style: {} },
  project_links: { kind: "other", sort_order: 0, meta: {} },
  project_money: { currency: "EUR", note_md: "" },
  project_money_lines: { status: "planned", created_by: "owner" },
  project_notes: {
    category: "note",
    tags: [],
    source: "text",
    author_kind: "admin",
    author_label: "admin",
    is_money: false,
  },
  project_repos: { ordinal: 1 },
  projects: {
    context_md: "",
    goals_md: "",
    status: "active",
    position_x: 0,
    position_y: 0,
    cover_opacity: 0.35,
    phase: "idea",
  },
  regions: { title: "", colour: "teal", opacity: 0.12, z_index: 0 },
  tags: { colour: "teal", position: { x: 0, y: 0 } },
  task_events: { payload: {} },
  tasks: {
    description_md: "",
    status: "todo",
    priority: "medium",
    is_ai_blocker: false,
    assignee_type: "unassigned",
    origin: "ui",
    sort_order: 0,
    metadata: {},
  },
};

/** Timestamp columns that default to now, besides `created_at` and `updated_at`. */
export const NOW_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  interactions: ["occurred_at"],
  project_phase_history: ["changed_at"],
};

/**
 * Foreign keys whose rows go away with the row they point at (`on delete cascade`). The others that
 * a visitor can reach are `on delete set null`.
 */
const CASCADES: ReadonlySet<string> = new Set([
  "access_grants_profile_id_fkey",
  "access_grants_project_id_fkey",
  "access_grants_team_id_fkey",
  "approvals_task_id_fkey",
  "atlas_decisions_task_id_fkey",
  "board_projects_board_id_fkey",
  "board_projects_project_id_fkey",
  "calendar_event_contacts_contact_id_fkey",
  "calendar_event_contacts_event_id_fkey",
  "contact_emails_contact_id_fkey",
  "interaction_contacts_contact_id_fkey",
  "interaction_contacts_interaction_id_fkey",
  "interaction_transcripts_interaction_id_fkey",
  "mail_message_tags_tag_id_fkey",
  "organization_domains_organization_id_fkey",
  "project_contacts_contact_id_fkey",
  "project_contacts_project_id_fkey",
  "project_edges_source_id_fkey",
  "project_edges_target_id_fkey",
  "project_links_project_id_fkey",
  "project_money_lines_project_id_fkey",
  "project_money_project_id_fkey",
  "project_notes_project_id_fkey",
  "project_phase_history_project_id_fkey",
  "project_repos_project_id_fkey",
  "project_tags_project_id_fkey",
  "project_tags_tag_id_fkey",
  "reports_project_id_fkey",
  "share_links_project_id_fkey",
  "task_attachments_task_id_fkey",
  "task_events_task_id_fkey",
  "tasks_parent_task_id_fkey",
  "tasks_project_id_fkey",
  "team_members_profile_id_fkey",
  "team_members_team_id_fkey",
]);

export const cascades = (key: ForeignKey): boolean => CASCADES.has(key.name);
export const keysTo = (table: string): readonly ForeignKey[] =>
  FOREIGN_KEYS.filter((key) => key.target === table);
export const keysFrom = (table: string): readonly ForeignKey[] =>
  FOREIGN_KEYS.filter((key) => key.table === table);

export const isTable = (name: string): boolean => Object.hasOwn(TABLES, name);
