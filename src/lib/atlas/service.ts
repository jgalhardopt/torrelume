/**
 * `POST /api/jarvis/monitor` — docs/02 §3.
 *
 * `handleMonitor` is the whole route: secret, body cap, Zod, the qualification
 * rule from docs/00 §5.4, the 6 h dedupe, the LLM turn, the `atlas_decisions`
 * row and the dispatch. It returns a plain status + body so it can be unit
 * tested against `createMemoryAtlasRepository()`; the handler in
 * `src/app/api/jarvis/monitor/route.ts` only builds dependencies and logs.
 *
 * Two invariants drive the shape of this file:
 *
 * 1. **The caller is pg_net.** After validation every answer is 200, so a retry
 *    storm can never turn into duplicate alerts (docs/02 §3). The only 5xx is a
 *    storage failure *before* anything was sent — retrying that is safe and
 *    desirable.
 * 2. **The decision row is written before the dispatch.** It is both the audit
 *    trail and (through the `atlas.triaged` event) the dedupe key, so a crash
 *    mid-dispatch leaves a record rather than a silent repeat.
 */
import { tr } from "@/i18n/atlas";
import {
  MAX_BODY_BYTES,
  monitorWebhookBodySchema,
  type AtlasChannel,
  type AtlasPromptContext,
  type AtlasVerdict,
  type ErrorEnvelope,
  type MonitorWebhookBody,
  type TaskRecord,
} from "@/lib/contracts";
import { requireWebhookSecret, SUPABASE_WEBHOOK_HEADER } from "@/lib/auth/api-keys";
import { ApiError, toApiError, validationError } from "@/lib/auth/errors";
import type { AtlasAlertPayload } from "@/lib/contracts/hermes";
import type { Json } from "@/lib/db/types";
import type { RateLimiter } from "@/lib/ratelimit";
import { oneLine } from "@/lib/security/one-line";
import { readCappedBody } from "@/lib/security/read-body";
import { LlmError, type TriageInput, type TriageResult } from "@/lib/llm/types";
import { sendTelegramMessage, type FetchLike } from "@/lib/telegram/client";
import { formatAlert } from "@/lib/telegram/format";

import { sendHermesAlert, taskDeepLink } from "./alert";
import { isQuietHours, localIsoDateTime } from "./quiet-hours";
import {
  ATLAS_ACTOR,
  ATLAS_NOTIFIED_EVENT,
  ATLAS_TRIAGED_EVENT,
  DEDUPE_WINDOW_MS,
  type AtlasRepository,
} from "./repository";

/* -------------------------------------------------------------------------- */
/* Dependencies                                                                */
/* -------------------------------------------------------------------------- */

export interface MonitorConfig {
  /** `SUPABASE_WEBHOOK_SECRET` — docs/02 §1.3. */
  webhookSecret: string | undefined;
  /** `NEXT_PUBLIC_SITE_URL`, used for the deep link in every alert. */
  siteUrl: string;
  hermesBaseUrl: string | undefined;
  /** `HERMES_WEBHOOK_SECRET_ALERT`. */
  hermesAlertSecret: string | undefined;
  telegramBotToken: string | undefined;
  telegramChatId: string | undefined;
  /** `ATLAS_QUIET_HOURS`, e.g. "23:00-08:00" in the instance's zone. */
  quietHours: string | undefined;
  /**
   * `ATLAS_ALERT_CHANNEL`. A critical alert carries text that another key, an agent or a mail
   * wrote. `telegram` (the default) sends it to the owner as a plain message. `hermes` hands it to
   * the assistant, which may add a voice note and take the answer, and which reads that text as a
   * turn while holding its tools: opt in to that.
   */
  alertChannel: AlertChannel;
  /** `ATLAS_TRIAGE_DAILY_LIMIT`: model calls per 24 hours; past it tasks wait for the briefing. */
  dailyTriageLimit: number;
}

export type AlertChannel = "telegram" | "hermes";

export const DEFAULT_DAILY_TRIAGE_LIMIT = 200;
/** How often Atlas may interrupt, whatever the model says. */
export const ALERTS_PER_HOUR = { limit: 10, windowMs: 60 * 60_000 } as const;
/** Quiet hours are for production incidents only: two a night is an incident, ten is a loop. */
export const ALERTS_PER_QUIET_PERIOD = { limit: 2, windowMs: 12 * 60 * 60_000 } as const;
const DAY_MS = 24 * 60 * 60_000;
/**
 * How much of the two limits above is for tasks that no agent waits on. The rest is kept for an agent's
 * question, however many tasks somebody marks urgent: the webhook does not say who did.
 */
const SHARE_WITHOUT_QUESTION = 0.75;
const shareOf = (limit: number): number => Math.ceil(limit * SHARE_WITHOUT_QUESTION);

/**
 * What tasks with a colleague's words may use of the limits above, taken first: one person who marks
 * hundreds of tasks urgent must not leave an agent's question without a model or an alert.
 */
export const TRIAGE_PER_COLLEAGUE = { limit: 20, windowMs: DAY_MS } as const;
export const COLLEAGUE_ALERTS_PER_HOUR = { limit: 5, windowMs: 60 * 60_000 } as const;
export const COLLEAGUE_ALERTS_PER_QUIET_PERIOD = { limit: 1, windowMs: 12 * 60 * 60_000 } as const;

export interface MonitorDeps {
  repo: AtlasRepository;
  now: () => Date;
  /** `src/lib/llm/triage.ts`'s `triage`, injected so tests never hit a provider. */
  triage: (input: TriageInput) => Promise<TriageResult>;
  fetch: FetchLike;
  /** Counts interruptions and model calls; one per process (`deps.ts`). */
  limiter: RateLimiter;
  config: MonitorConfig;
}

/** One structured log line per request (same contract as the ingest route). */
export interface MonitorLog {
  route: "monitor";
  status: number;
  event_type: MonitorWebhookBody["type"] | null;
  task_id: string | null;
  verdict: AtlasVerdict | null;
  channel: AtlasChannel | null;
  notified: boolean;
  /** Why the task was not triaged, when it was not. */
  skipped: string | null;
  error: string | null;
}

/** Superset of the frozen `monitorResponseSchema`: the extra keys are diagnostics. */
export interface MonitorResponseBody {
  verdict: AtlasVerdict;
  notified: boolean;
  channel: AtlasChannel | null;
  skipped?: string;
  deduplicated?: true;
}

export interface MonitorOutcome {
  status: number;
  body: MonitorResponseBody | ErrorEnvelope;
  log: MonitorLog;
}

/** `atlas_decisions.model` when both providers failed and no model answered. */
export const LLM_UNAVAILABLE_MODEL = "unavailable";

/** `atlas_decisions.model` when the daily limit left no model to ask. */
export const TRIAGE_LIMIT_MODEL = "limit";

/** Fail-safe summary stored when the LLM could not be reached (docs/02 §3). */
const LLM_FAILURE_SUMMARY = tr("Automatic triage unavailable; task flagged for review.");

const TRIAGE_LIMIT_SUMMARY = tr("Daily triage limit reached; task flagged for review.");

/** Statuses that can no longer justify interrupting the owner. */
const CLOSED_STATUSES = new Set(["done", "cancelled"]);

/* -------------------------------------------------------------------------- */
/* Entry point                                                                 */
/* -------------------------------------------------------------------------- */

export async function handleMonitor(deps: MonitorDeps, request: Request): Promise<MonitorOutcome> {
  let body: MonitorWebhookBody | null = null;

  try {
    // `Headers.get` is case-insensitive, so the canonical spelling is fine.
    requireWebhookSecret(request.headers.get(SUPABASE_WEBHOOK_HEADER), deps.config.webhookSecret);

    const raw = await readBody(request);
    body = parseBody(raw);

    const skip = skipReason(body);
    if (skip) return skipped(body, skip);

    const since = new Date(deps.now().getTime() - DEDUPE_WINDOW_MS).toISOString();
    const previous = await deps.repo.findRecentTriage(body.record.id, since);
    if (previous) {
      return deduplicated(body, previous.verdict);
    }

    return await triageAndDispatch(deps, body);
  } catch (error) {
    const apiError = toApiError(error);
    return {
      status: apiError.status,
      body: apiError.toEnvelope(),
      log: {
        route: "monitor",
        status: apiError.status,
        event_type: body?.type ?? null,
        task_id: body?.record.id ?? null,
        verdict: null,
        channel: null,
        notified: false,
        skipped: null,
        error: apiError.code,
      },
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Request handling                                                            */
/* -------------------------------------------------------------------------- */

/** 64 KB cap (docs/02 header), enforced while the body streams in. */
async function readBody(request: Request): Promise<string> {
  const raw = await readCappedBody(request, MAX_BODY_BYTES);
  if (raw === "too_large") throw ApiError.payloadTooLarge();
  if (raw === "unreadable") throw ApiError.invalidRequest("Could not read the request body");
  return raw;
}

function parseBody(raw: string): MonitorWebhookBody {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    // A malformed Database Webhook body is a Zod-class failure for the caller.
    throw ApiError.validationFailed({ fieldErrors: { _: ["Body is not valid JSON"] } });
  }

  const parsed = monitorWebhookBodySchema.safeParse(json);
  if (!parsed.success) throw validationError(parsed.error);
  return parsed.data;
}

/** docs/00 §5.4: only `is_ai_blocker` or `priority = 'urgent'` reaches Atlas. */
export function qualifies(task: TaskRecord): boolean {
  return task.is_ai_blocker || task.priority === "urgent";
}

/**
 * Why this delivery should not be triaged, or `null` to proceed.
 *
 * The trigger fires on INSERT and on an "escalate" UPDATE, but the
 * route re-checks: a webhook is an untrusted caller and the trigger may be
 * widened later. On an UPDATE the task must have *become* interesting, so a
 * save that only touches the title of an already-urgent task stays silent.
 */
function skipReason(body: MonitorWebhookBody): string | null {
  const task = body.record;
  if (!qualifies(task)) return "not_hitl_or_urgent";
  if (CLOSED_STATUSES.has(task.status)) return "task_closed";
  if (body.type === "UPDATE" && body.old_record && qualifies(body.old_record)) {
    return "not_an_escalation";
  }
  return null;
}

function skipped(body: MonitorWebhookBody, reason: string): MonitorOutcome {
  return {
    status: 200,
    body: { verdict: "ignore", notified: false, channel: null, skipped: reason },
    log: {
      route: "monitor",
      status: 200,
      event_type: body.type,
      task_id: body.record.id,
      verdict: null,
      channel: null,
      notified: false,
      skipped: reason,
      error: null,
    },
  };
}

function deduplicated(body: MonitorWebhookBody, verdict: AtlasVerdict | null): MonitorOutcome {
  const previous = verdict ?? "ignore";
  return {
    status: 200,
    body: { verdict: previous, notified: false, channel: null, deduplicated: true },
    log: {
      route: "monitor",
      status: 200,
      event_type: body.type,
      task_id: body.record.id,
      verdict: previous,
      channel: null,
      notified: false,
      skipped: "deduplicated",
      error: null,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Triage + dispatch                                                           */
/* -------------------------------------------------------------------------- */

interface Verdict {
  verdict: AtlasVerdict;
  summary: string;
  action: string | null;
  model: string;
  tokensIn: number | null;
  tokensOut: number | null;
  /** Set when both providers failed; stored in `atlas_decisions.reasoning`. */
  error: string | null;
}

/** No model call left today: the task waits for the briefing, and nobody is paged for it. */
const TRIAGE_LIMIT_VERDICT: Verdict = {
  verdict: "notify",
  summary: TRIAGE_LIMIT_SUMMARY,
  action: null,
  model: TRIAGE_LIMIT_MODEL,
  tokensIn: null,
  tokensOut: null,
  error: null,
};

async function triageAndDispatch(
  deps: MonitorDeps,
  body: MonitorWebhookBody,
): Promise<MonitorOutcome> {
  const task = body.record;
  const now = deps.now();
  const quietHours = isQuietHours(now, deps.config.quietHours);
  const projectName = await readProjectName(deps, task);

  const context: AtlasPromptContext = {
    task,
    project_name: projectName,
    origin: task.origin,
    source: task.source,
    local_time: localIsoDateTime(now),
    quiet_hours: quietHours,
  };

  const mayAsk =
    (task.edited_by === null ||
      deps.limiter.check(`atlas:triage:person:${task.edited_by}`, TRIAGE_PER_COLLEAGUE).ok) &&
    (task.is_ai_blocker ||
      deps.limiter.check("atlas:triage:no-question", {
        limit: shareOf(deps.config.dailyTriageLimit),
        windowMs: DAY_MS,
      }).ok) &&
    deps.limiter.check("atlas:triage", {
      limit: deps.config.dailyTriageLimit,
      windowMs: DAY_MS,
    }).ok;
  const verdict = mayAsk ? await runTriage(deps, context) : TRIAGE_LIMIT_VERDICT;

  // Storage first: these two writes are the audit trail and the dedupe key, so
  // a failure here is the one case worth a 5xx (nothing has been sent yet).
  const decision = await deps.repo.insertDecision({
    task_id: task.id,
    model: verdict.model,
    verdict: verdict.verdict,
    summary: verdict.summary,
    action: verdict.action,
    reasoning: verdict.error,
    tokens_in: verdict.tokensIn,
    tokens_out: verdict.tokensOut,
    // `notify` waits for the briefing; `critical` is stamped after dispatch.
    channel: verdict.verdict === "notify" ? ("briefing" satisfies AtlasChannel) : null,
    notified_at: null,
  });

  await deps.repo.insertEvent({
    task_id: task.id,
    type: ATLAS_TRIAGED_EVENT,
    actor: ATLAS_ACTOR,
    payload: {
      decision_id: decision.id,
      verdict: verdict.verdict,
      model: verdict.model,
      quiet_hours: quietHours,
      ...(verdict.error ? { error: verdict.error } : {}),
    } satisfies Json,
  });

  const dispatched = await dispatch(deps, task, projectName, verdict, quietHours);

  // Past this point an alert may already have been delivered, so nothing is
  // allowed to fail the request: the bookkeeping is best effort.
  await recordDispatch(deps, task.id, decision.id, verdict, dispatched, now);

  return {
    status: 200,
    body: {
      verdict: verdict.verdict,
      notified: dispatched.notified,
      channel: dispatched.channel,
    },
    log: {
      route: "monitor",
      status: 200,
      event_type: body.type,
      task_id: task.id,
      verdict: verdict.verdict,
      channel: dispatched.channel,
      notified: dispatched.notified,
      skipped: null,
      error: verdict.error ?? dispatched.error,
    },
  };
}

/** The project name is prompt context only; losing it must not cost the alert. */
async function readProjectName(deps: MonitorDeps, task: TaskRecord): Promise<string | null> {
  if (!task.project_id) return null;
  try {
    const row = await deps.repo.getTaskWithProject(task.id);
    return row?.project_name ?? null;
  } catch {
    return null;
  }
}

/**
 * docs/02 §3: "on parse failure the verdict is `notify` (fail-safe)". `triage()`
 * throws on a parse failure *and* on transport failures; both land here and are
 * treated the same way, with the reason kept in `reasoning`.
 */
async function runTriage(deps: MonitorDeps, context: AtlasPromptContext): Promise<Verdict> {
  try {
    const result = await deps.triage(context);
    return {
      verdict: result.verdict,
      summary: result.summary,
      action: result.action || null,
      model: result.model,
      tokensIn: result.usage.input,
      tokensOut: result.usage.output,
      error: null,
    };
  } catch (error) {
    return {
      verdict: "notify",
      summary: LLM_FAILURE_SUMMARY,
      action: null,
      model: LLM_UNAVAILABLE_MODEL,
      tokensIn: null,
      tokensOut: null,
      // An LlmError's text is ours (`src/lib/llm`); anything else may quote what it choked on.
      error: `llm_error: ${error instanceof LlmError ? error.message : "unexpected error"}`,
    };
  }
}

interface Dispatched {
  notified: boolean;
  channel: AtlasChannel | null;
  error: string | null;
}

/** What waits for the briefing instead of interrupting; `markDelivered` keeps the reason. */
const held = (error: string | null): Dispatched => ({
  notified: false,
  channel: "briefing",
  error,
});

/**
 * May this alert interrupt the owner now? The model proposes, this decides: it read text that
 * anyone with an ingest key can write. Taken only when a message is about to go out.
 */
function mayInterrupt(deps: MonitorDeps, quietHours: boolean, task: TaskRecord): boolean {
  if (!task.is_ai_blocker && !quietHours) {
    const share = { ...ALERTS_PER_HOUR, limit: shareOf(ALERTS_PER_HOUR.limit) };
    if (!deps.limiter.check("atlas:alerts:no-question", share).ok) return false;
  }
  if (task.edited_by !== null) {
    const share = quietHours ? COLLEAGUE_ALERTS_PER_QUIET_PERIOD : COLLEAGUE_ALERTS_PER_HOUR;
    const key = quietHours ? "atlas:alerts:quiet:colleagues" : "atlas:alerts:colleagues";
    if (!deps.limiter.check(key, share).ok) return false;
  }
  return quietHours
    ? deps.limiter.check("atlas:alerts:quiet", ALERTS_PER_QUIET_PERIOD).ok
    : deps.limiter.check("atlas:alerts", ALERTS_PER_HOUR).ok;
}

async function dispatch(
  deps: MonitorDeps,
  task: TaskRecord,
  projectName: string | null,
  verdict: Verdict,
  quietHours: boolean,
): Promise<Dispatched> {
  if (verdict.verdict === "ignore") return { notified: false, channel: null, error: null };

  // `notify` normally waits for the briefing (docs/02 §3). The exception is a
  // HITL task whose triage failed: an agent is stuck on the owner and nobody knows
  // how urgent it is, so the fail-safe pings him directly, but not at night.
  const failSafe = verdict.error !== null && task.is_ai_blocker && !quietHours;
  if (verdict.verdict === "notify" && !failSafe) return held(null);
  const colleague = task.edited_by !== null;
  if (!mayInterrupt(deps, quietHours, task)) return held("alert limit reached");

  const url = taskDeepLink(deps.config.siteUrl, task.id, task.project_id);
  const alert: AlertText = {
    title: oneLine(task.title, 200) || task.id,
    summary: oneLine(verdict.summary, 200) || LLM_FAILURE_SUMMARY,
    action: verdict.action === null ? null : oneLine(verdict.action, 120) || null,
    project: projectName === null ? null : oneLine(projectName, 200) || null,
  };

  let hermesError: string | null = null;
  // Never a colleague's words: on that channel the assistant reads them as a turn, holding its tools.
  if (verdict.verdict === "critical" && deps.config.alertChannel === "hermes" && !colleague) {
    const payload: AtlasAlertPayload = {
      task_id: task.id,
      ...alert,
      priority: task.priority,
      is_ai_blocker: task.is_ai_blocker,
      deadline_at: toIsoOrNull(task.deadline_at),
      url,
    };
    const hermes = await sendHermesAlert(payload, {
      baseUrl: deps.config.hermesBaseUrl,
      secret: deps.config.hermesAlertSecret,
      fetch: deps.fetch,
    });
    if (hermes.ok) return { notified: true, channel: "hermes", error: null };
    hermesError = hermes.error ?? null;
  }

  const telegram = await sendTelegram(deps, task, alert, verdict.verdict, url);
  if (telegram.notified) return { ...telegram, error: hermesError };
  // Nothing went out: the briefing is the last place the owner can still see it.
  return held([hermesError, telegram.error].filter(Boolean).join("; ") || null);
}

/** The words of an alert, cleaned: other people wrote them. */
interface AlertText {
  title: string;
  summary: string;
  action: string | null;
  project: string | null;
}

async function sendTelegram(
  deps: MonitorDeps,
  task: TaskRecord,
  alert: AlertText,
  verdict: AtlasVerdict,
  url: string,
): Promise<Dispatched> {
  const text = formatAlert(
    {
      title: alert.title,
      project: alert.project,
      priority: task.priority,
      is_ai_blocker: task.is_ai_blocker,
      url,
    },
    { verdict, summary: alert.summary, action: alert.action },
  );

  const result = await sendTelegramMessage(
    { chatId: deps.config.telegramChatId ?? "", text, parseMode: "HTML" },
    { botToken: deps.config.telegramBotToken, fetch: deps.fetch },
  );

  return result.ok
    ? { notified: true, channel: "telegram-direct", error: null }
    : { notified: false, channel: null, error: result.error ?? "telegram: unknown error" };
}

/** Stamps channel/notified_at/error. Best effort: the alert already went out. */
async function recordDispatch(
  deps: MonitorDeps,
  taskId: string,
  decisionId: string,
  verdict: Verdict,
  dispatched: Dispatched,
  now: Date,
): Promise<void> {
  const reasoning = [verdict.error, dispatched.error].filter(Boolean).join("; ") || null;

  try {
    await deps.repo.markDelivered(decisionId, {
      channel: dispatched.channel,
      notified_at: dispatched.notified ? now.toISOString() : null,
      reasoning,
    });
    if (dispatched.notified) {
      await deps.repo.insertEvent({
        task_id: taskId,
        type: ATLAS_NOTIFIED_EVENT,
        actor: ATLAS_ACTOR,
        payload: { decision_id: decisionId, channel: dispatched.channel } satisfies Json,
      });
    }
  } catch {
    /* Telemetry only — never turn a delivered alert into a pg_net retry. */
  }
}

function toIsoOrNull(value: string | null): string | null {
  if (!value) return null;
  // Postgres `row_to_json` emits `2026-01-01 09:00:00+00`: space-separated and
  // with a two-digit offset, neither of which `Date` or the frozen
  // `atlasAlertPayloadSchema` (ISO-8601 with offset) accepts.
  const normalised = value.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
  const parsed = new Date(normalised);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}
