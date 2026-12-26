/**
 * Guest share handlers — docs/02 §5.
 *
 * Everything the `/share/[token]` page and the `/api/share/*` routes do lives
 * here as plain async functions over a `ShareRepository`, so the route files
 * stay thin and the whole surface is unit-testable against the in-memory
 * repository. No Supabase, no Next.js, no environment reads.
 *
 * Security shape (docs/00 §6, docs/02 §1.5):
 *  - the raw token only ever exists in the URL; it is hashed with the pepper by
 *    `verifyShareToken` before any row is loaded;
 *  - an unknown token is a 404 and an out-of-scope task is a 404, so neither is
 *    distinguishable from "does not exist";
 *  - a revoked or expired link is a 410 — it existed, it no longer works;
 *  - the guest view carries six task fields and nothing else: no assignee, no
 *    agent names, no metadata, no project id, no internal notes.
 */
import { parseJsonBody } from "@/lib/agent-api/http";
import {
  assertTaskInScope,
  requireCanComplete,
  shareActor,
  verifyShareToken,
  type ShareLinkRecord,
} from "@/lib/auth/share-token";
import {
  RATE_LIMITS,
  shareCompleteRequestSchema,
  shareNoteRequestSchema,
  shareTokenSchema,
  uuidSchema,
  type ErrorEnvelope,
  type ShareCompleteRequest,
  type ShareCompleteResponse,
  type ShareNoteRequest,
  type ShareNoteResponse,
  type ShareTask as ShareTaskDto,
  type ShareView,
} from "@/lib/contracts";
import { sha256Hex } from "@/lib/crypto/hash";
import type { Json } from "@/lib/db/types";
import { createRateLimiter, retryAfterSeconds, type RateLimiter } from "@/lib/ratelimit";
import { clientIp, ipBucket } from "@/lib/security/client-ip";
import { sortByAbsoluteUrgency } from "@/lib/tasks/sort";

import { ShareError, toShareError } from "./errors";
import {
  CLOSED_STATUSES,
  GUEST_COMPLETED_EVENT,
  type ShareLink,
  type ShareRepository,
  type ShareTask,
} from "./repository";

/* -------------------------------------------------------------------------- */
/* Dependencies                                                               */
/* -------------------------------------------------------------------------- */

export interface ShareDeps {
  repo: ShareRepository;
  /** `SHARE_TOKEN_PEPPER`; undefined makes every request a 500, never a bypass. */
  pepper: string | undefined;
  now: () => Date;
  /** Injected so tests get an isolated window; production shares one per process. */
  limiter: RateLimiter;
}

/** What the caller looks like to the limiter. */
export interface ShareRequestContext {
  /** The caller's rate-limit bucket (`ipBucket`): the address the trusted proxy saw. */
  ip: string;
  /** The raw token, used only to derive a limiter key (never logged). */
  token: string;
}

/**
 * docs/02 §1.5 fixes the read limit at 60/min per IP. It says nothing about
 * writes, which are far more expensive, so they get 20/min.
 */
export const SHARE_RATE_LIMITS = {
  read: { limit: RATE_LIMITS.sharePerMinutePerIp, windowMs: 60_000 },
  write: { limit: 20, windowMs: 60_000 },
} as const;

/** `task_events.type` written by a guest (docs/01 §3, docs/02 §5). */
export { GUEST_COMPLETED_EVENT };
export const GUEST_NOTE_EVENT = "guest.note";

/* -------------------------------------------------------------------------- */
/* Request context                                                            */
/* -------------------------------------------------------------------------- */

export function requestContext(source: Request | Headers, token: string): ShareRequestContext {
  return { ip: ipBucket(clientIp(source)), token };
}

/**
 * Limiter key for a token. Deliberately *not* the stored `token_hash`: a peppered
 * hash has no business sitting in a process-local map, and an unpeppered digest
 * is enough to group requests that carry the same token.
 */
function tokenKey(token: string): string {
  return sha256Hex(token).slice(0, 16);
}

/** Exported for `./notes.ts`, which limits its reads and writes by the same rules. */
export function enforceRateLimit(
  deps: ShareDeps,
  ctx: ShareRequestContext,
  kind: "read" | "write",
): void {
  const options = SHARE_RATE_LIMITS[kind];
  // IP first: a blocked IP must not also burn the token's budget.
  const byIp = deps.limiter.check(`share:${kind}:ip:${ctx.ip}`, options);
  if (!byIp.ok) throw ShareError.rateLimited(byIp.retryAfterMs);

  const byToken = deps.limiter.check(`share:${kind}:token:${tokenKey(ctx.token)}`, options);
  if (!byToken.ok) throw ShareError.rateLimited(byToken.retryAfterMs);
}

/* -------------------------------------------------------------------------- */
/* Link resolution                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Hashes the token and loads the link, mapping `verifyShareToken`'s single 401
 * onto the guest-facing split: unknown → 404, revoked/expired → 410. The link
 * record found during the lookup is remembered so the classification needs no
 * second query.
 */
export async function loadLink(deps: ShareDeps, token: string): Promise<ShareLink> {
  const parsed = shareTokenSchema.safeParse(token);
  if (!parsed.success) throw ShareError.notFound("Share link not found");

  // A holder rather than a `let`: the assignment happens inside the callback, and
  // control-flow analysis would otherwise narrow the captured variable to `never`.
  const seen: { link: ShareLink | null } = { link: null };
  const lookup = async (tokenHash: string): Promise<ShareLinkRecord | null> => {
    seen.link = await deps.repo.findLinkByHash(tokenHash);
    return seen.link;
  };

  try {
    await verifyShareToken(parsed.data, lookup, { pepper: deps.pepper, now: deps.now() });
  } catch (error) {
    const shareError = toShareError(error);
    // A missing pepper is a server fault, not a bad link — let the 500 through.
    if (shareError.code === "internal_error") throw shareError;
    const link = seen.link;
    if (link === null) throw ShareError.notFound("Share link not found");
    throw ShareError.gone(link.revoked_at !== null ? "Share link revoked" : "Share link expired");
  }

  // `verifyShareToken` returning means `lookup` produced a row.
  const link = seen.link;
  if (link === null) throw ShareError.notFound("Share link not found");
  return link;
}

/** Strips a task down to the six fields `shareTaskSchema` allows (docs/02 §5). */
function toShareTaskDto(task: ShareTask): ShareTaskDto {
  return {
    id: task.id,
    title: task.title,
    description_md: task.description_md,
    status: task.status,
    priority: task.priority,
    deadline_at: task.deadline_at,
  };
}

async function buildView(deps: ShareDeps, link: ShareLink): Promise<ShareView> {
  const tasks = await deps.repo.listTasksForLink(link);
  const projectName =
    link.scope === "project" && link.project_id !== null
      ? await deps.repo.getProjectName(link.project_id)
      : null;

  return {
    label: link.label,
    scope: link.scope,
    can_complete: link.can_complete,
    expires_at: link.expires_at,
    project_name: projectName,
    tasks: sortByAbsoluteUrgency(tasks).map(toShareTaskDto),
  };
}

/* -------------------------------------------------------------------------- */
/* Handlers (throwing form — used by the page and by the outcome wrappers)    */
/* -------------------------------------------------------------------------- */

/** `GET /share/[token]` and `GET /api/share/[token]`. Throws `ShareError`. */
export async function resolveShare(
  deps: ShareDeps,
  ctx: ShareRequestContext,
): Promise<{ link: ShareLink; view: ShareView }> {
  enforceRateLimit(deps, ctx, "read");
  const link = await loadLink(deps, ctx.token);
  return { link, view: await buildView(deps, link) };
}

/** Whether this link still lists the task: the filter of `listTasksForLink`, for one row. */
function isListed(link: ShareLink, task: ShareTask): boolean {
  if (task.archived_at !== null || task.deleted_at !== null) return false;
  return (
    link.scope === "task_list" || !(CLOSED_STATUSES as readonly string[]).includes(task.status)
  );
}

/** Loads the task and proves it is inside the link's scope, or 404s. */
async function loadTaskInScope(
  deps: ShareDeps,
  link: ShareLink,
  taskId: string,
): Promise<ShareTask> {
  // `:id` is user input. Without this, a non-uuid path segment reaches
  // PostgREST and comes back as a 500 with a database message; a guest must see
  // the same 404 they get for a task that is simply not theirs.
  if (!uuidSchema.safeParse(taskId).success) throw ShareError.notFound("Task not found");

  const task = await deps.repo.getTask(taskId);
  if (task === null) throw ShareError.notFound("Task not found");
  // Throws `ApiError` 404 — an out-of-scope task looks exactly like a missing one.
  assertTaskInScope(link, task);
  return task;
}

/**
 * `POST /api/share/[token]/tasks/[id]/complete`. Idempotent: re-sending the same
 * `done` value returns the same status and writes no second event.
 *
 * `done: true` works on a task the guest can see and that is not cancelled. `done: false` is the
 * undo of this link's own tick and nothing else: a guest who kept an id must not reopen work the
 * owner closed, cancelled, blocked or archived.
 */
export async function completeShareTask(
  deps: ShareDeps,
  ctx: ShareRequestContext,
  taskId: string,
  body: ShareCompleteRequest,
): Promise<ShareCompleteResponse> {
  enforceRateLimit(deps, ctx, "write");
  const link = await loadLink(deps, ctx.token);
  // Throws `ApiError` 403 when the link is read-only.
  requireCanComplete(link);

  const task = await loadTaskInScope(deps, link, taskId);
  const at = deps.now().toISOString();
  const target = body.done ? "done" : "todo";

  const closedHere =
    task.status === "done" &&
    task.archived_at === null &&
    (await deps.repo.wasClosedBy(task.id, shareActor(link)));
  // A task this link closed left the project's list, but its undo still works.
  if (!closedHere && !isListed(link, task)) throw ShareError.notFound("Task not found");

  if (task.status === target) {
    await deps.repo.touchLinkUse(link.id, at);
    return { status: task.status };
  }
  if (body.done ? task.status === "cancelled" : !closedHere) {
    throw ShareError.forbidden(
      body.done ? "This task is cancelled" : "Only a task this link completed can be reopened",
    );
  }

  const updated = await deps.repo.completeTask(task.id, body.done, at);
  const payload: Json = {
    done: body.done,
    from: task.status,
    to: updated.status,
    ...(body.note === undefined ? {} : { note: body.note }),
  };
  await deps.repo.insertEvent({
    task_id: task.id,
    type: GUEST_COMPLETED_EVENT,
    actor: shareActor(link),
    payload,
  });
  await deps.repo.touchLinkUse(link.id, at);

  return { status: updated.status };
}

/**
 * `POST /api/share/[token]/tasks/[id]/note`. A read-only link cannot leave notes
 * either — `can_complete` is the one "this guest may write" flag in the schema.
 */
export async function addShareNote(
  deps: ShareDeps,
  ctx: ShareRequestContext,
  taskId: string,
  body: ShareNoteRequest,
): Promise<ShareNoteResponse> {
  enforceRateLimit(deps, ctx, "write");
  const link = await loadLink(deps, ctx.token);
  requireCanComplete(link);

  const task = await loadTaskInScope(deps, link, taskId);
  if (
    !isListed(link, task) &&
    !(task.archived_at === null && (await deps.repo.wasClosedBy(task.id, shareActor(link))))
  ) {
    throw ShareError.notFound("Task not found");
  }
  const at = deps.now().toISOString();

  await deps.repo.insertEvent({
    task_id: task.id,
    type: GUEST_NOTE_EVENT,
    actor: shareActor(link),
    payload: { note: body.note },
  });
  await deps.repo.touchLinkUse(link.id, at);

  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* Outcome wrappers (used by the route handlers)                              */
/* -------------------------------------------------------------------------- */

/** One structured log line per request; `withRequestLog` folds this in. */
export interface ShareLog {
  route: string;
  status: number;
  /** `share_links.id` once the link resolved; never the token. */
  link_id: string | null;
  task_id: string | null;
  /** `project_notes.id` on the `/notes` routes; absent everywhere else. */
  note_id?: string | null;
  error: string | null;
}

export interface ShareOutcome<T> {
  status: number;
  body: T | ErrorEnvelope;
  headers: Record<string, string>;
  log: ShareLog;
}

export function failure(route: string, taskId: string | null, error: unknown): ShareOutcome<never> {
  const shareError = toShareError(error);
  const headers: Record<string, string> =
    shareError.retryAfterMs === undefined
      ? {}
      : { "retry-after": String(retryAfterSeconds(shareError.retryAfterMs)) };

  return {
    status: shareError.status,
    body: shareError.toEnvelope(),
    headers,
    log: {
      route,
      status: shareError.status,
      link_id: null,
      task_id: taskId,
      error: shareError.code,
    },
  };
}

/** `GET /api/share/[token]` — the same view the page renders, as JSON. */
export async function handleShareView(
  deps: ShareDeps,
  request: Request,
  token: string,
): Promise<ShareOutcome<ShareView>> {
  const route = "share.view";
  try {
    const { link, view } = await resolveShare(deps, requestContext(request, token));
    return {
      status: 200,
      body: view,
      headers: {},
      log: { route, status: 200, link_id: link.id, task_id: null, error: null },
    };
  } catch (error) {
    return failure(route, null, error);
  }
}

export async function handleShareComplete(
  deps: ShareDeps,
  request: Request,
  token: string,
  taskId: string,
): Promise<ShareOutcome<ShareCompleteResponse>> {
  const route = "share.complete";
  try {
    const ctx = requestContext(request, token);
    const body = await parseJsonBody(request, shareCompleteRequestSchema);
    const result = await completeShareTask(deps, ctx, taskId, body);
    return {
      status: 200,
      body: result,
      headers: {},
      log: { route, status: 200, link_id: null, task_id: taskId, error: null },
    };
  } catch (error) {
    return failure(route, taskId, error);
  }
}

export async function handleShareNote(
  deps: ShareDeps,
  request: Request,
  token: string,
  taskId: string,
): Promise<ShareOutcome<ShareNoteResponse>> {
  const route = "share.note";
  try {
    const ctx = requestContext(request, token);
    const body = await parseJsonBody(request, shareNoteRequestSchema);
    const result = await addShareNote(deps, ctx, taskId, body);
    return {
      status: 200,
      body: result,
      headers: {},
      log: { route, status: 200, link_id: null, task_id: taskId, error: null },
    };
  } catch (error) {
    return failure(route, taskId, error);
  }
}

/* -------------------------------------------------------------------------- */
/* Page resolution                                                            */
/* -------------------------------------------------------------------------- */

export type ShareResolution =
  | { kind: "ok"; view: ShareView }
  | { kind: "not_found" }
  | { kind: "gone"; reason: "revoked" | "expired" }
  | { kind: "rate_limited" }
  | { kind: "error" };

/** Every failure state a page can render. Shared with `./page-view.ts`. */
export type ShareResolutionFailure = Exclude<ShareResolution, { kind: "ok" }>;

/**
 * A thrown `ShareError` as the state a server component renders: a page cannot return an
 * arbitrary status code. Exported so the notes-aware page resolver (`./page-view.ts`) maps a
 * failure exactly as this one does, rather than growing a second, drifting copy of the switch.
 */
export function classifyShareFailure(error: unknown): ShareResolutionFailure {
  const shareError = toShareError(error);
  switch (shareError.code) {
    case "not_found":
      return { kind: "not_found" };
    case "gone":
      return {
        kind: "gone",
        reason: shareError.message.includes("revoked") ? "revoked" : "expired",
      };
    case "rate_limited":
      return { kind: "rate_limited" };
    default:
      return { kind: "error" };
  }
}

/**
 * Non-throwing variant for the server component: React pages cannot return an
 * arbitrary status code, so the page renders one of these states instead.
 */
export async function resolveShareForPage(
  deps: ShareDeps,
  ctx: ShareRequestContext,
): Promise<ShareResolution> {
  try {
    const { view } = await resolveShare(deps, ctx);
    return { kind: "ok", view };
  } catch (error) {
    return classifyShareFailure(error);
  }
}

/** A limiter shared by every share route inside one Node process. */
export const shareLimiter: RateLimiter = createRateLimiter();
