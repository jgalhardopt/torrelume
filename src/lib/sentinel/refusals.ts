/**
 * Which refusals mean "the agent tried to act outside its mandate". The one place this is decided: the
 * out-of-mandate rule counts only `scope` refusals (3 in 10 minutes, or the daily limit → pause +
 * critical alert), the briefing splits refused attempts into `scope`, `after_pause` and `ordinary`,
 * and both read this module.
 *
 * Reasons, as written to `audit_log.reason` by `mandate_authorize`, the MCP RPCs and the hooks RPCs:
 *   scope       — the mandate does not cover it: a missing capability, a project (or a task of a
 *                 project) outside the mandate. On the gateway: `refused_mandate` (Bifrost's
 *                 `model_blocked` / `provider_blocked`: a model or provider the live key does not
 *                 allow; and `access_not_found`: a key Bifrost does not know, which may be a probe
 *                 or a stolen key as well as a deleted one, so it stays suspicious).
 *   after_pause — "chamadas depois de pausa": the mandate, its key or its agent
 *                 is stopped (paused, expired, revoked, a revoked key, a key suspended by "Parar
 *                 tudo" — `key_suspended` —, an inactive agent), and the
 *                 caller has not noticed yet, e.g. the Claude Code status line after "Parar tudo". Not an
 *                 attempt beyond the mandate: never counted by the out-of-mandate rule, only shown
 *                 in the briefing (digest) as their own number. On the gateway: `refused_paused`
 *                 (migration 085: Bifrost's `access_blocked`, a known
 *                 virtual key that is inactive or expired; the ledger puller maps it,
 *                 src/lib/sentinel/ledger.ts). Before 085 these were recorded as `refused_mandate`,
 *                 and those old rows stay so.
 *   ordinary    — bad input (`invalid_*`, `invalid_input`), things that do not exist or do not
 *                 match (`not_found`, `task_not_in_project`, `parent_not_in_project`,
 *                 `series_not_in_project`, `unknown_assignee`, `unknown_tool`), a global key
 *                 (`no_mandate`: no mandate to pause), rate limits, idempotency conflicts, archived
 *                 or HITL tasks, internal errors, and any reason not listed above. On the gateway:
 *                 `refused_budget` (the spend rule's business) and `refused_rate`.
 *
 * The rule also counts only refusals since the mandate's current status began
 * (`mandates.status_changed_at`, src/lib/sentinel/pg-store.ts), so the gateway's refusals of a
 * paused mandate's disabled key, or anything before a resume, never re-pause it afterwards.
 *
 * An unknown reason is `ordinary` on purpose: a pause is a strong action, and a new reason should
 * be added to SCOPE_REASONS deliberately (with a test) rather than pause agents by accident.
 * Pre-auth rejects on /api/mcp and /api/hooks/claude-code (no key, malformed or unknown key, a
 * blocked IP, `busy`) carry no verified identity: the routes fold them into one `mcp.auth`
 * / `hooks.auth` row per IP per minute (reason `auth_failed`, no mandate, `metadata.count`
 * attempts). With no mandate they never reach the out-of-mandate rule; the briefing counts them as
 * ordinary, in attempts (`sentinel_briefing` weighs such a row by its count).
 */

export const SCOPE_REASONS: ReadonlySet<string> = new Set([
  "capability_missing",
  "project_not_in_mandate",
  "task_not_in_mandate",
]);

/** "Chamadas depois de pausa": the caller is stopped, not out of scope. */
export const AFTER_PAUSE_REASONS: ReadonlySet<string> = new Set([
  "mandate_paused",
  "mandate_expired",
  "mandate_revoked",
  "key_revoked",
  // "Parar tudo" suspends the global keys (migration 080): a stop, not a scope refusal.
  "key_suspended",
  "agent_inactive",
]);

/**
 * Gateway outcomes (usage_ledger.outcome) that are scope refusals. The out-of-mandate rule reads this
 * set (pg-store.ts) and nothing else of the gateway's: `refused_paused` never pauses anyone.
 */
export const SCOPE_GATEWAY_OUTCOMES: ReadonlySet<string> = new Set(["refused_mandate"]);

/**
 * Gateway outcomes that are calls to a stopped key (migration 085): a
 * known key, inactive (a pause or "Parar tudo") or expired. The briefing's `after_pause`, never scope.
 * An unknown key (`access_not_found`) is not one: it stays `refused_mandate`.
 */
export const AFTER_PAUSE_GATEWAY_OUTCOMES: ReadonlySet<string> = new Set(["refused_paused"]);

export type RefusalKind = "scope" | "after_pause" | "ordinary";

export function classifyRefusal(reason: string | null | undefined): RefusalKind {
  if (reason === null || reason === undefined) return "ordinary";
  if (SCOPE_REASONS.has(reason)) return "scope";
  if (AFTER_PAUSE_REASONS.has(reason)) return "after_pause";
  return "ordinary";
}

export function classifyGatewayRefusal(outcome: string | null | undefined): RefusalKind {
  if (outcome === null || outcome === undefined) return "ordinary";
  if (SCOPE_GATEWAY_OUTCOMES.has(outcome)) return "scope";
  if (AFTER_PAUSE_GATEWAY_OUTCOMES.has(outcome)) return "after_pause";
  return "ordinary";
}
