/**
 * How the app writes dates, money, durations and enum values.
 * Import from `@/lib/format`; the files behind it are an implementation detail.
 * Pure and framework-free: server components, client components and tests all call the same
 * functions, so a server render and its hydration print the same string.
 */
export {
  NO_VALUE,
  dayKey,
  formatDate,
  formatDateShort,
  formatDateTime,
  formatDateTimeCompact,
  formatDateTimeShort,
  formatDay,
  formatRelative,
  formatTime,
  toDate,
  zoneLabel,
  type DateInput,
} from "./datetime";
export {
  DAYS_FROM_MS,
  formatDeadline,
  formatHours,
  formatSpan,
  type DeadlineOptions,
  type DeadlinePhrase,
} from "./duration";
export { formatMoney, formatNumber, type Currency } from "./money";
export {
  AGENT_KIND_LABEL,
  AGENT_WORK_STATE_LABEL,
  API_KEY_KIND_LABEL,
  API_KEY_STATE_LABEL,
  API_SCOPE_LABEL,
  APPROVAL_DECISION_LABEL,
  ASSIGNEE_TYPE_LABEL,
  ATLAS_VERDICT_LABEL,
  DECIDED_VIA_LABEL,
  MANDATE_CAPABILITY_LABEL,
  MANDATE_ROLE_LABEL,
  MANDATE_STATUS_LABEL,
  PROJECT_PHASE_LABEL,
  PROJECT_STATUS_LABEL,
  SENTINEL_ACTION_LABEL,
  SENTINEL_SEVERITY_LABEL,
  INVITE_STATUS_LABEL,
  SERVICE_STATE_LABEL,
  SHARE_LINK_STATE_LABEL,
  SHARE_SCOPE_LABEL,
  TASK_ORIGIN_LABEL,
  TASK_PRIORITY_LABEL,
  TASK_STATUS_LABEL,
  USAGE_METER_LABEL,
  USAGE_OUTCOME_LABEL,
  actorLabel,
  apiKeyState,
  eventLabel,
  isKnownEventType,
  humanizeEnum,
  type AgentWorkState,
  type ApiKeyState,
  type InviteStatus,
  type ProjectStatus,
  type ServiceState,
  type ShareLinkState,
} from "./labels";
export {
  STATUS_META,
  statusLabel,
  statusMeta,
  type StatusKind,
  type StatusKinds,
  type StatusMeta,
  type StatusTone,
} from "./status";
