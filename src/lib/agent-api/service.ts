/**
 * Agent API — docs/02 §4.
 *
 * The exported `handle*` functions are the whole of each route: auth, scope,
 * the body cap, validation, the reads/writes and the error envelope. The route
 * files under `src/app/api/agent/**` only build the dependencies, log one line
 * and map the outcome onto a `NextResponse`, exactly like the ingest route
 *. Everything below the `handle*` layer is plain async functions over
 * an `AgentRepository`, so the unit tests run against the in-memory one.
 */
import { interpolate } from "@/i18n/core";
import {
  agentApproveRequestSchema,
  agentCommentRequestSchema,
  agentDelegateRequestSchema,
  agentExternalRefRequestSchema,
  agentNoteRequestSchema,
  agentStatusRequestSchema,
  agentTaskListQuerySchema,
  agentTaskPatchRequestSchema,
  type AgentApproveRequest,
  type AgentApproveResponse,
  type AgentCommentResponse,
  type AgentDelegateRequest,
  type AgentDelegateResponse,
  type AgentExternalRefResponse,
  type AgentNoteRequest,
  type AgentNoteResponse,
  type AgentProjectListResponse,
  type AgentStatusResponse,
  type AgentTaskDetailResponse,
  type AgentTaskListQuery,
  type AgentTaskListResponse,
  type AgentTaskPatchRequest,
  type AgentTaskPatchResponse,
  type WritableTaskStatus,
} from "@/lib/contracts";
import {
  externalRefNotYours,
  externalRefTaken,
  isExternalRefTaken,
  notTaskOwner,
  ownsTask,
} from "@/lib/agents/task-owner";
import { ApiError } from "@/lib/auth/errors";
import { hasScope, type VerifiedApiKey } from "@/lib/auth/api-keys";
import { ownerAgent } from "@/lib/agents/owner";
import { isAtlasKey, keyAgent, normaliseKeyName } from "@/lib/agents/key-agent";
import {
  buildAgendaToday,
  lisbonDayWindow,
  withTaskTitles,
  type AgendaTodaySection,
  type LisbonDayWindow,
} from "@/lib/calendar/briefing";
import { listEvents, type CalendarEvent } from "@/lib/calendar/service";
import { log } from "@/lib/log";
import type { MailDigestSection } from "@/lib/mail/digest-briefing";
import { normaliseTags } from "@/lib/notes/tags";
import { sortByAbsoluteUrgency } from "@/lib/tasks/sort";

import { DUE_SOON_MS, buildBriefing, type AgentBriefing } from "./briefing";
import { loadSeguimentos } from "./crm";
import {
  parseJsonBody,
  parseProjectRef,
  parseQuery,
  parseTaskId,
  runAgentRoute,
  type AgentDeps,
  type AgentOutcome,
} from "./http";
import {
  summaryContextOf,
  toAgentProject,
  toApproval,
  toProjectRef,
  toTaskDetail,
  toTaskEvent,
  toTaskSummary,
  type SummaryContext,
} from "./mappers";
import {
  BRIEFING_CHANNEL,
  BRIEFING_TASK_LIMIT,
  TASK_EVENT_LIMIT,
  isArchived,
  type AgentRef,
  type AgentTaskRow,
  type ApprovalRow,
  type ProjectRow,
  type TaskUpdate,
} from "./repository";

export type { AgentDeps, AgentOutcome } from "./http";

/**
 * `task_events.type` for `PATCH /api/agent/tasks/:id` (docs/02 §4 addendum:
 * "Emits `task.updated`"). The column is plain `text` with no check constraint
 * (`20260916000003_tables.sql`), so the dotted kind the addendum names is stored
 * verbatim next to the existing `update`/`comment`/`approval.decided` rows.
 */
export const TASK_UPDATED_EVENT = "task.updated";

/* -------------------------------------------------------------------------- */
/* Route entry points                                                         */
/* -------------------------------------------------------------------------- */

/** `GET /api/agent/tasks` — scope `agent:read`. */
export function handleListTasks(
  deps: AgentDeps,
  request: Request,
): Promise<AgentOutcome<AgentTaskListResponse>> {
  return runAgentRoute(
    deps,
    request,
    { route: "agent.tasks.list", scope: "agent:read" },
    async () => ({
      status: 200,
      body: await listTasks(deps, parseQuery(request, agentTaskListQuerySchema)),
    }),
  );
}

/** `GET /api/agent/tasks/:id` — scope `agent:read`. */
export function handleGetTask(
  deps: AgentDeps,
  request: Request,
  id: string,
): Promise<AgentOutcome<AgentTaskDetailResponse>> {
  return runAgentRoute(
    deps,
    request,
    { route: "agent.tasks.get", scope: "agent:read" },
    async () => {
      const taskId = parseTaskId(id);
      return { status: 200, body: await getTask(deps, taskId), taskId };
    },
  );
}

/** `POST /api/agent/tasks/:id/comment` — scope `agent:act`. */
export function handleComment(
  deps: AgentDeps,
  request: Request,
  id: string,
): Promise<AgentOutcome<AgentCommentResponse>> {
  return runAgentRoute(
    deps,
    request,
    { route: "agent.tasks.comment", scope: "agent:act" },
    async (key) => {
      const taskId = parseTaskId(id);
      const body = await parseJsonBody(request, agentCommentRequestSchema);
      return {
        status: 200,
        body: await actOnTask(deps, key, taskId, { kind: "comment", note_md: body.note_md }),
        taskId,
      };
    },
  );
}

/** `POST /api/agent/tasks/:id/status` — scope `agent:act`. */
export function handleStatus(
  deps: AgentDeps,
  request: Request,
  id: string,
): Promise<AgentOutcome<AgentStatusResponse>> {
  return runAgentRoute(
    deps,
    request,
    { route: "agent.tasks.status", scope: "agent:act" },
    async (key) => {
      const taskId = parseTaskId(id);
      const body = await parseJsonBody(request, agentStatusRequestSchema);
      return {
        status: 200,
        body: await actOnTask(deps, key, taskId, { kind: "status", status: body.status }),
        taskId,
      };
    },
  );
}

/** `POST /api/agent/tasks/:id/external-ref` — scope `agent:act`. */
export function handleExternalRef(
  deps: AgentDeps,
  request: Request,
  id: string,
): Promise<AgentOutcome<AgentExternalRefResponse>> {
  return runAgentRoute(
    deps,
    request,
    { route: "agent.tasks.external-ref", scope: "agent:act" },
    async (key) => {
      const taskId = parseTaskId(id);
      const body = await parseJsonBody(request, agentExternalRefRequestSchema);
      return {
        status: 200,
        body: await actOnTask(deps, key, taskId, {
          kind: "external-ref",
          external_ref: body.external_ref,
        }),
        taskId,
      };
    },
  );
}

/** `POST /api/agent/tasks/:id/approve` — scope `approvals:decide`. */
export function handleApprove(
  deps: AgentDeps,
  request: Request,
  id: string,
): Promise<AgentOutcome<AgentApproveResponse>> {
  return runAgentRoute(
    deps,
    request,
    { route: "agent.tasks.approve", scope: "approvals:decide" },
    async (key) => {
      const taskId = parseTaskId(id);
      const body = await parseJsonBody(request, agentApproveRequestSchema);
      return { status: 200, body: await decideApproval(deps, key, taskId, body), taskId };
    },
  );
}

/** `GET /api/agent/briefing` — scope `agent:read`. */
export function handleBriefing(
  deps: AgentDeps,
  request: Request,
): Promise<AgentOutcome<AgentBriefing>> {
  return runAgentRoute(
    deps,
    request,
    { route: "agent.briefing", scope: "agent:read" },
    async (key) => ({
      status: 200,
      // The Seguimentos section names people: only for a key that may read contacts.
      // The mail digest goes to Atlas's mail key only (checked by the binding).
      body: await briefing(deps, { contacts: hasScope(key, "contacts:read"), key }),
    }),
  );
}

/* ---------------- The later routes of docs/02 §4 (ADR-0009) ---------------- */

/** `GET /api/agent/projects` — scope `agent:read`. */
export function handleListProjects(
  deps: AgentDeps,
  request: Request,
): Promise<AgentOutcome<AgentProjectListResponse>> {
  return runAgentRoute(
    deps,
    request,
    { route: "agent.projects.list", scope: "agent:read" },
    async () => ({ status: 200, body: await listProjects(deps) }),
  );
}

/** `POST /api/agent/projects/:ref/notes` — scope `agent:act`. */
export function handleCreateNote(
  deps: AgentDeps,
  request: Request,
  ref: string,
): Promise<AgentOutcome<AgentNoteResponse>> {
  return runAgentRoute(
    deps,
    request,
    {
      route: "agent.projects.notes.create",
      scope: "agent:act",
      amountsAllowed: (body) =>
        typeof body === "object" && body !== null && "money" in body && body.money === true,
    },
    async (key) => {
      const projectRef = parseProjectRef(ref);
      const body = await parseJsonBody(request, agentNoteRequestSchema);
      return { status: 201, body: await createProjectNote(deps, key, projectRef, body) };
    },
  );
}

/** `PATCH /api/agent/tasks/:id` — scope `agent:act`. */
export function handlePatchTask(
  deps: AgentDeps,
  request: Request,
  id: string,
): Promise<AgentOutcome<AgentTaskPatchResponse>> {
  return runAgentRoute(
    deps,
    request,
    { route: "agent.tasks.patch", scope: "agent:act" },
    async (key) => {
      const taskId = parseTaskId(id);
      const body = await parseJsonBody(request, agentTaskPatchRequestSchema);
      return { status: 200, body: await patchTask(deps, key, taskId, body), taskId };
    },
  );
}

/** `POST /api/agent/tasks/:id/delegate` — scope `agent:act`. */
export function handleDelegate(
  deps: AgentDeps,
  request: Request,
  id: string,
): Promise<AgentOutcome<AgentDelegateResponse>> {
  return runAgentRoute(
    deps,
    request,
    { route: "agent.tasks.delegate", scope: "agent:act" },
    async (key) => {
      const taskId = parseTaskId(id);
      const body = await parseJsonBody(request, agentDelegateRequestSchema);
      return { status: 202, body: await delegate(deps, key, taskId, body), taskId };
    },
  );
}

/* -------------------------------------------------------------------------- */
/* GET /api/agent/tasks                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Filtered list, sorted HITL > priority > deadline (docs/02 §4).
 *
 * Without an explicit `status` the caller gets open work only: an agent asking
 * "what is on my plate" should not page through last month's done tasks. A
 * `project` or `assignee` that does not exist is a caller error (404), not a
 * silent empty list — same rule as the ingest route.
 */
export async function listTasks(
  deps: AgentDeps,
  query: AgentTaskListQuery,
): Promise<AgentTaskListResponse> {
  const project = query.project === undefined ? null : await requireProject(deps, query.project);
  const assignee = query.assignee === undefined ? null : await requireAgent(deps, query.assignee);
  const owner = assignee === null ? null : ownerAgent(await deps.repo.listAgents());

  const rows = await deps.repo.listTasks({
    status: query.status,
    projectId: project?.id,
    assigneeId: assignee?.id,
    assigneeIsOwner: assignee !== null && assignee.id === owner?.id,
    hitl: query.hitl,
    limit: query.limit,
  });

  const context = await summaryContext(deps);
  const tasks = sortByAbsoluteUrgency(rows).map((task) => toTaskSummary(task, context));
  return { tasks, count: tasks.length };
}

/* -------------------------------------------------------------------------- */
/* GET /api/agent/tasks/:id                                                   */
/* -------------------------------------------------------------------------- */

/** Task with project context, subtasks, the last 20 events and pending approvals. */
export async function getTask(deps: AgentDeps, taskId: string): Promise<AgentTaskDetailResponse> {
  const task = await requireTask(deps, taskId);

  const [subtasks, events, approvals, context] = await Promise.all([
    deps.repo.listSubtasks(task.id),
    deps.repo.listEvents(task.id, TASK_EVENT_LIMIT),
    deps.repo.listPendingApprovalsForTask(task.id),
    summaryContext(deps),
  ]);

  // `listProjects()` hides archived projects; a task can still belong to one, and
  // an agent reading that task should still get its context.
  const project =
    task.project_id === null
      ? null
      : (context.projects.get(task.project_id) ?? (await deps.repo.findProject(task.project_id)));
  const full: SummaryContext =
    project && !context.projects.has(project.id)
      ? { ...context, projects: new Map([...context.projects, [project.id, project]]) }
      : context;

  return {
    task: toTaskDetail(task, full),
    project:
      project === null
        ? null
        : { ...toProjectRef(project), context_md: project.context_md, goals_md: project.goals_md },
    subtasks: sortByAbsoluteUrgency(subtasks).map((subtask) => toTaskSummary(subtask, full)),
    events: events.map(toTaskEvent),
    pending_approvals: approvals.map(toApproval),
  };
}

/* -------------------------------------------------------------------------- */
/* POST /api/agent/tasks/:id/{comment,status,external-ref}                    */
/* -------------------------------------------------------------------------- */

export type AgentAction =
  | { kind: "comment"; note_md: string }
  | { kind: "status"; status: WritableTaskStatus }
  | { kind: "external-ref"; external_ref: string };

export type AgentActionResponse =
  AgentCommentResponse | AgentStatusResponse | AgentExternalRefResponse;

/**
 * The three write actions share one shape: resolve the task, apply the change,
 * then record a `task_events` row whose `actor` is the API key name (docs/02 §2
 * and §4). The `tasks_log_status_change` trigger also records status moves, but
 * it cannot see the API key and attributes them to `system`; this event is the
 * one that carries the actor.
 */
export async function actOnTask(
  deps: AgentDeps,
  key: VerifiedApiKey,
  taskId: string,
  action: { kind: "comment"; note_md: string },
): Promise<AgentCommentResponse>;
export async function actOnTask(
  deps: AgentDeps,
  key: VerifiedApiKey,
  taskId: string,
  action: { kind: "status"; status: WritableTaskStatus },
): Promise<AgentStatusResponse>;
export async function actOnTask(
  deps: AgentDeps,
  key: VerifiedApiKey,
  taskId: string,
  action: { kind: "external-ref"; external_ref: string },
): Promise<AgentExternalRefResponse>;
export async function actOnTask(
  deps: AgentDeps,
  key: VerifiedApiKey,
  taskId: string,
  action: AgentAction,
): Promise<AgentActionResponse>;
export async function actOnTask(
  deps: AgentDeps,
  key: VerifiedApiKey,
  taskId: string,
  action: AgentAction,
): Promise<AgentActionResponse> {
  const task = await requireTask(deps, taskId);

  switch (action.kind) {
    case "comment": {
      const event = await deps.repo.insertEvent({
        task_id: task.id,
        type: "comment",
        actor: key.source,
        payload: { via: "agent-api", note_md: action.note_md },
      });
      return { task_id: task.id, event_id: event.id };
    }

    case "status": {
      const updated = await deps.repo.updateTask(task.id, { status: action.status });
      await deps.repo.insertEvent({
        task_id: task.id,
        type: "update",
        actor: key.source,
        payload: {
          via: "agent-api",
          fields: ["status"],
          from: task.status,
          status: action.status,
        },
      });
      return { task_id: task.id, status: updated.status };
    }

    case "external-ref": {
      const agents = await deps.repo.listAgents();
      const holders = await deps.repo.findTasksByExternalRef(action.external_ref, task.id);
      if (holders.some((holder) => !ownsTask(key, holder, agents))) {
        throw externalRefNotYours(action.external_ref);
      }
      const from = task.external_ref;
      const updated = await deps.repo
        .updateTask(task.id, { external_ref: action.external_ref })
        .catch((error: unknown) => {
          throw isExternalRefTaken(error) ? externalRefTaken(action.external_ref) : error;
        });
      await deps.repo.insertEvent({
        task_id: task.id,
        type: "update",
        actor: key.source,
        payload: {
          via: "agent-api",
          fields: ["external_ref"],
          from,
          external_ref: action.external_ref,
          // Who put the card there (`src/lib/hermes/card.ts`).
          key_agent_id: keyAgent(key, agents)?.id ?? null,
          ...(hasScope(key, "tasks:any") ? { tasks_any: true } : {}),
        },
      });
      return { task_id: task.id, external_ref: updated.external_ref ?? action.external_ref };
    }
  }
}

/* -------------------------------------------------------------------------- */
/* POST /api/agent/tasks/:id/approve                                          */
/* -------------------------------------------------------------------------- */

/**
 * Did this key, or another key of the same agent, file the request? Any one match is enough:
 *   - the key id and the agent id the ingest route stored on the approval;
 *   - `tasks.source`, the asking key's name (`hermes:dev`) or, over MCP, `agent:<slug>`. It covers
 *     requests older than those two columns, and a key replaced by one of the same name.
 */
function filedByCaller(
  key: VerifiedApiKey,
  approval: ApprovalRow,
  task: AgentTaskRow,
  agents: readonly AgentRef[],
): boolean {
  if (approval.requested_by_key_id === key.id) return true;
  const caller = keyAgent(key, agents);
  if (caller !== null && approval.requested_by_agent_id === caller.id) return true;
  if (task.source === null) return false;

  const asked = normaliseKeyName(task.source);
  if (asked === normaliseKeyName(key.source)) return true;
  if (caller === null) return false;
  const askedAs = keyAgent({ source: asked.replace(/^agent:/, ""), agentId: null }, agents);
  return askedAs?.id === caller.id;
}

/**
 * Resolves an approval, clears `is_ai_blocker` and sets the task back to `todo`
 * (docs/02 §4). Deciding an already decided approval is a 409 rather than a
 * silent overwrite: Atlas retrying a voice approval must not flip the owner's answer.
 */
export async function decideApproval(
  deps: AgentDeps,
  key: VerifiedApiKey,
  taskId: string,
  body: AgentApproveRequest,
): Promise<AgentApproveResponse> {
  // ADR-0026 D2, fact 2 — Atlas holds `approvals:decide` to relay the owner's voice approvals. A mail
  // window must never be one of those: if it were, Atlas could approve its own request. Mail grants
  // live in their own table and `mail_grant_decide` needs the owner's session anyway; this says so
  // plainly instead of a 404, before anything else is looked up.
  if ((await deps.repo.isMailGrant(taskId)) || (await deps.repo.isMailGrant(body.approval_id))) {
    throw ApiError.forbidden(
      interpolate("Mail access is decided by {owner} in {app}, not through the Agent API"),
      {
        reason: "mail_grant",
      },
    );
  }

  const task = await requireTask(deps, taskId);

  const approval = await deps.repo.findApproval(body.approval_id);
  if (!approval || approval.task_id !== task.id) {
    throw ApiError.notFound(`No approval '${body.approval_id}' on task '${task.id}'`);
  }
  if (approval.decision !== "pending") {
    throw ApiError.conflict(`Approval '${approval.id}' is already ${approval.decision}`, {
      decision: approval.decision,
    });
  }

  const agents = await deps.repo.listAgents();
  if (filedByCaller(key, approval, task, agents)) {
    throw ApiError.forbidden(
      interpolate("The key or agent that asked cannot answer; {owner} decides it in {app}"),
      { reason: "own_request" },
    );
  }

  const now = deps.now().toISOString();
  // ADR-0014 — one atomic write (the `decide_approval` RPC): decision, unblock and audit
  // event, with `decision = 'pending'` as the compare-and-set. The pre-read above is only for the
  // friendly message. `null` means a concurrent caller decided it in between.
  const decided = await deps.repo.decideApproval({
    approvalId: approval.id,
    decision: body.decision,
    answerMd: body.answer_md ?? null,
    // docs/01 §2: `decided_via` is where the answer came from. Atlas's own key
    // means a voice/Telegram approval; any other key is a plain API call.
    decidedVia: isAtlasKey(key, agents) ? "atlas" : "api",
    decidedAt: now,
    actor: key.source,
    payload: {
      via: "agent-api",
      decision: body.decision,
      has_answer: body.answer_md !== undefined,
    },
  });

  if (decided === null) {
    throw ApiError.conflict(`Approval '${approval.id}' was decided concurrently`, {
      decision: body.decision,
    });
  }

  // Resume the blocked Hermes kanban card with the decision (docs/02 §6.1
  // `unblock`). Best-effort, never throws: the decision is already committed.
  await deps.resumeApproval?.({
    approvalTaskId: approval.task_id,
    decision: body.decision,
    answer: body.answer_md,
  });

  return {
    task_id: task.id,
    approval_id: approval.id,
    decision: decided.decision,
    status: "todo",
    is_ai_blocker: false,
  };
}

/* -------------------------------------------------------------------------- */
/* GET /api/agent/briefing                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Today's calendar rows for the briefing, or null when they cannot be read. Never
 * throws: a missing calendar binding (tests), a service error or a thrown client all degrade the
 * `agenda_today` section to null and leave the rest of the briefing alone. The access rule is the
 * calendar GET's: the briefing route already demands `agent:read` from a global key, the same scope
 * `GET /api/agent/calendar/events` asks for (ADR-0023 D7).
 */
async function readTodayEvents(
  deps: AgentDeps,
  window: LisbonDayWindow,
): Promise<CalendarEvent[] | null> {
  if (!deps.calendar?.db) return null;
  try {
    const result = await listEvents(
      { from: window.from.toISOString(), to: window.to.toISOString() },
      deps.calendar,
    );
    if (result.ok) return result.events;
    log("warn", "agent.briefing.agenda_unavailable", { error: result.error.code });
  } catch (error) {
    log("warn", "agent.briefing.agenda_unavailable", {
      error: error instanceof Error ? error.message : "unknown",
    });
  }
  return null;
}

/**
 * The `mail_digest` section for the calling key, or null. Never throws: a missing
 * binding (tests), no key id, or a failed read all leave the section null.
 */
async function readMailDigest(
  deps: AgentDeps,
  keyId: string | undefined,
  now: Date,
): Promise<MailDigestSection | null> {
  if (!deps.mailDigest || keyId === undefined) return null;
  try {
    return await deps.mailDigest(keyId, now);
  } catch {
    log("warn", "agent.briefing.mail_digest_unavailable", {});
    return null;
  }
}

/**
 * The `agenda_today` section from the rows: linked task titles come from the tasks the briefing
 * already loaded, then one lookup for the rest. A failed lookup leaves those titles null, not the
 * section.
 */
async function agendaToday(
  deps: AgentDeps,
  rows: readonly CalendarEvent[],
  date: string,
  loaded: readonly AgentTaskRow[],
): Promise<AgendaTodaySection> {
  const section = buildAgendaToday(rows, date);
  const linked = new Map(loaded.map((task) => [task.id, task]));
  const missing = [
    ...new Set(
      section.events.flatMap((event) =>
        event.task_id !== null && !linked.has(event.task_id) ? [event.task_id] : [],
      ),
    ),
  ];
  if (missing.length > 0) {
    try {
      for (const task of await deps.repo.findTasksByIds(missing)) linked.set(task.id, task);
    } catch (error) {
      log("warn", "agent.briefing.agenda_task_titles", {
        error: error instanceof Error ? error.message : "unknown",
      });
    }
  }
  return withTaskTitles(section, linked);
}

/**
 * Everything Atlas needs for one briefing, in seven parallel reads (the sixth, the
 * Sentinela section, and the seventh, the agenda of the day, may fail without failing the
 * briefing). For Atlas's own key the `notify` decisions it returns are stamped
 * `notified_at`/`channel = 'briefing'` on the way out (docs/01 §3), which is what makes "since the
 * last briefing" mean something: the next call will not repeat them.
 */
export async function briefing(
  deps: AgentDeps,
  options: { contacts?: boolean; key?: VerifiedApiKey } = {},
): Promise<AgentBriefing> {
  const now = deps.now();
  const day = lisbonDayWindow(now);
  // Started alongside the reads below; never fatal, null for any key but Atlas's.
  const mailDigest = readMailDigest(deps, options.key?.id, now);

  const [
    agents,
    projects,
    urgentFirst,
    dueSoon,
    pendingApprovals,
    notifications,
    sentinela,
    todayRows,
    seguimentos,
  ] = await Promise.all([
    deps.repo.listAgents(),
    // Counted in SQL, so the totals are right however many tasks there are.
    deps.repo.listProjectsWithCounts(),
    deps.repo.listOpenTasks(BRIEFING_TASK_LIMIT),
    // A low-priority deadline can sit past that limit; the deadline sections must not miss it.
    deps.repo.listTasksDueBefore(
      new Date(now.getTime() + DUE_SOON_MS).toISOString(),
      BRIEFING_TASK_LIMIT,
    ),
    deps.repo.listPendingApprovals(),
    deps.repo.listUndeliveredNotifications(),
    // Never fatal: a missing or failing Sentinela read is `null`.
    deps.sentinelBriefing ? deps.sentinelBriefing(now).catch(() => null) : Promise.resolve(null),
    // Never fatal either: an unreadable calendar is `agenda_today: null`.
    readTodayEvents(deps, day),
    // Never fatal, and only for a key holding contacts:read.
    options.contacts ? loadSeguimentos(deps.crm, now) : Promise.resolve(null),
  ]);

  const openTasks = [
    ...new Map([...urgentFirst, ...dueSoon].map((task) => [task.id, task])).values(),
  ];
  const openIds = new Set(openTasks.map((task) => task.id));
  const missing = [
    ...new Set(
      pendingApprovals.map((approval) => approval.task_id).filter((id) => !openIds.has(id)),
    ),
  ];
  const approvalTasks: AgentTaskRow[] =
    missing.length === 0 ? [] : await deps.repo.findTasksByIds(missing);

  const agenda =
    todayRows === null
      ? null
      : await agendaToday(deps, todayRows, day.date, [...openTasks, ...approvalTasks]).catch(
          () => null,
        );

  const result = buildBriefing({
    now,
    agents,
    projects,
    openTasks,
    pendingApprovals,
    approvalTasks,
    notifications,
    sentinela,
    agendaToday: agenda,
    seguimentos,
    mailDigest: await mailDigest,
  });

  // Reading a briefing delivers these alerts only when Atlas reads it: any other key that may read
  // would otherwise use them up unseen.
  if (notifications.length > 0 && options.key !== undefined && isAtlasKey(options.key, agents)) {
    await deps.repo.markNotificationsDelivered(
      notifications.map((notification) => notification.id),
      now.toISOString(),
      BRIEFING_CHANNEL,
    );
  }

  return result;
}

/* -------------------------------------------------------------------------- */
/* GET /api/agent/projects                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Every project Atlas may act on, sorted by name (docs/02 §4 addendum). Archived
 * projects are filtered in the repository, so what comes back is `active` or
 * `paused` — the two states a spoken "põe isto no projeto X" can land in.
 */
export async function listProjects(deps: AgentDeps): Promise<AgentProjectListResponse> {
  const projects = await deps.repo.listProjectsWithCounts();
  return { projects: projects.map(toAgentProject) };
}

/* -------------------------------------------------------------------------- */
/* POST /api/agent/projects/:ref/notes                                        */
/* -------------------------------------------------------------------------- */

/**
 * A timestamped project note (docs/01 §9.10), written with the same columns the
 * share-link surface uses: `author_kind: 'agent'` and `author_label: 'agent:<key
 * name>'`, so `displayAuthor` in `src/lib/share/notes.ts` shows it as plain
 * `atlas` and the panel cannot tell the two doors apart. `source` is `api`
 * because it arrived over HTTP, whatever the assistant heard.
 *
 * Tags are normalised, never rejected: a dictated tag list is worth keeping tidy
 * rather than bouncing (see `src/lib/notes/tags.ts`).
 */
export async function createProjectNote(
  deps: AgentDeps,
  key: VerifiedApiKey,
  ref: string,
  body: AgentNoteRequest,
): Promise<AgentNoteResponse> {
  if (body.money && !hasScope(key, "money:read")) {
    throw ApiError.forbidden("Only a key with money:read files a note under Money");
  }
  const project = await requireWritableProject(deps, ref);

  const note = await deps.repo.insertProjectNote({
    project_id: project.id,
    body_md: body.body_md,
    category: body.category,
    tags: normaliseTags(body.tags),
    source: "api",
    author_kind: "agent",
    author_label: `agent:${key.source}`,
    ...(body.money ? { is_money: true } : {}),
  });

  return { note_id: note.id };
}

/* -------------------------------------------------------------------------- */
/* PATCH /api/agent/tasks/:id                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The field edits `task.update` does not cover (docs/02 §4 addendum).
 *
 * Two side-effects mirror the UI exactly, so a task filed by voice is
 * indistinguishable from one dragged onto a node:
 *   - an `inbox` task gaining a project becomes `todo` (`fileTaskIntoProject`);
 *   - a task losing its project falls back to `inbox` — torrelume's own status for
 *     unfiled work (docs/01 §2), which is why it is not in `writableTaskStatus`.
 *
 * An unknown project or agent is a 404 rather than a silent no-op: Atlas
 * mis-hearing a name must be told, not guessed at.
 */
export async function patchTask(
  deps: AgentDeps,
  key: VerifiedApiKey,
  taskId: string,
  body: AgentTaskPatchRequest,
): Promise<AgentTaskPatchResponse> {
  const task = await requireTask(deps, taskId);

  const columns: TaskUpdate = {};
  if (body.title !== undefined) columns.title = body.title;
  if (body.description_md !== undefined) columns.description_md = body.description_md;
  if (body.priority !== undefined) columns.priority = body.priority;
  if (body.deadline_at !== undefined) columns.deadline_at = body.deadline_at;

  let project: ProjectRow | null = null;
  if (body.project !== undefined) {
    if (body.project === null) {
      columns.project_id = null;
      if (task.project_id !== null) columns.status = "inbox";
    } else {
      project = await requireWritableProject(deps, body.project);
      columns.project_id = project.id;
      if (task.status === "inbox") columns.status = "todo";
    }
  }

  if (body.assignee !== undefined) {
    if (body.assignee === null) {
      columns.assignee_id = null;
      columns.assignee_type = "unassigned";
    } else {
      const agent = await requireAgent(deps, body.assignee);
      // Being assigned is what makes a task the agent's own: a key cannot give itself that.
      const agents = await deps.repo.listAgents();
      if (agent.id === keyAgent(key, agents)?.id && !ownsTask(key, task, agents)) {
        throw notTaskOwner();
      }
      columns.assignee_id = agent.id;
      columns.assignee_type = agent.kind === "ai" ? "ai" : "human";
    }
  }

  if (body.priority === "urgent" && task.priority !== "urgent") deps.throttle?.interrupt(key.id);
  const updated = await deps.repo.updateTask(task.id, columns);

  await deps.repo.insertEvent({
    task_id: task.id,
    type: TASK_UPDATED_EVENT,
    actor: key.source,
    payload: { via: "agent-api", fields: Object.keys(columns) },
  });

  return { task: toTaskDetail(updated, await detailContext(deps, updated, project)) };
}

/* -------------------------------------------------------------------------- */
/* POST /api/agent/tasks/:id/delegate                                         */
/* -------------------------------------------------------------------------- */

/**
 * The same hand-off the UI's *Delegar* button performs, through the shared
 * `src/lib/hermes/delegate-core.ts` (docs/02 §6.1 payload unchanged — the Hermes host's
 * script parses it byte for byte).
 *
 * `409` when the task already carries an `external_ref`: that means a Kanban card
 * exists, and a second `create` would either be swallowed by the idempotency key
 * or produce a duplicate. `502 hermes_failed` when the bridge refuses — the task
 * is left unassigned with `metadata.delegation_error`, exactly as the action does.
 */
export async function delegate(
  deps: AgentDeps,
  key: VerifiedApiKey,
  taskId: string,
  body: AgentDelegateRequest,
): Promise<AgentDelegateResponse> {
  const run = deps.delegate;
  if (run === undefined) throw ApiError.internal("Delegation is not configured");

  const task = await requireTask(deps, taskId);
  if (task.external_ref !== null && task.external_ref.length > 0) {
    throw ApiError.conflict(`Task '${task.id}' is already delegated`, {
      external_ref: task.external_ref,
    });
  }

  const agent = requireAiAgent(await requireAgent(deps, body.agent));
  // The rule of `patchTask`: a key cannot make another key's task its own agent's by delegating it.
  const agents = await deps.repo.listAgents();
  if (agent.id === keyAgent(key, agents)?.id && !ownsTask(key, task, agents)) throw notTaskOwner();

  const outcome = await run({
    task,
    agent: {
      id: agent.id,
      name: agent.name,
      slug: agent.slug,
      hermes_profile: agent.hermes_profile,
    },
    actor: key.source,
    via: "agent-api",
    brief: body.instructions_md,
  });

  if (!outcome.ok) {
    if (outcome.kind === "hermes") {
      throw ApiError.hermesFailed(`Hermes refused the delegation: ${outcome.message}`, {
        code: outcome.code,
        status: outcome.status,
      });
    }
    if (outcome.kind === "not_found") throw ApiError.notFound(`No task with id '${taskId}'`);
    // The pinned repo does not belong to the task's project.
    if (outcome.kind === "validation") throw ApiError.invalidRequest(outcome.message);
    // The database's own words: for the log, not for the caller.
    throw new Error(`delegate: ${outcome.message}`);
  }

  return { external_ref: outcome.external_ref };
}

/* -------------------------------------------------------------------------- */
/* Shared resolution                                                          */
/* -------------------------------------------------------------------------- */

async function summaryContext(deps: AgentDeps): Promise<SummaryContext> {
  const [agents, projects] = await Promise.all([deps.repo.listAgents(), deps.repo.listProjects()]);
  return summaryContextOf(agents, projects);
}

async function requireTask(deps: AgentDeps, id: string): Promise<AgentTaskRow> {
  const task = await deps.repo.findTaskById(id);
  if (!task) throw ApiError.notFound(`No task with id '${id}'`);
  return task;
}

async function requireProject(deps: AgentDeps, ref: string) {
  const project = await deps.repo.findProject(ref);
  if (!project) throw ApiError.notFound(`No project '${ref}'`);
  return project;
}

async function requireAgent(deps: AgentDeps, slug: string): Promise<AgentRef> {
  const agent = await deps.repo.findAgentBySlug(slug);
  if (!agent) throw ApiError.notFound(`No agent '${slug}'`);
  return agent;
}

/**
 * A note or a re-file is aimed at a project that still exists **and** is still on
 * the board: an archived project is a 404 to an agent, the same answer
 * `listProjectsWithCounts` implies by leaving it out.
 */
async function requireWritableProject(deps: AgentDeps, ref: string): Promise<ProjectRow> {
  const project = await requireProject(deps, ref);
  if (isArchived(project)) throw ApiError.notFound(`Project '${ref}' is archived`);
  return project;
}

/** Only an `ai` agent with a Hermes profile can be delegated to — same rule as the UI action. */
function requireAiAgent(agent: AgentRef): AgentRef & { hermes_profile: string } {
  if (agent.kind !== "ai") {
    throw ApiError.invalidRequest(`Agent '${agent.slug}' is not an AI executor`);
  }
  const profile = agent.hermes_profile;
  if (profile === null || profile.trim().length === 0) {
    throw ApiError.invalidRequest(`Agent '${agent.slug}' has no Hermes profile configured`);
  }
  return { ...agent, hermes_profile: profile };
}

/**
 * The lookup maps `toTaskDetail` needs, with the task's own project folded in even
 * when `listProjects()` hides it (archived) — the same widening `getTask` does.
 */
async function detailContext(
  deps: AgentDeps,
  task: AgentTaskRow,
  known: ProjectRow | null,
): Promise<SummaryContext> {
  const context = await summaryContext(deps);
  if (task.project_id === null || context.projects.has(task.project_id)) return context;

  const project =
    known?.id === task.project_id ? known : await deps.repo.findProject(task.project_id);
  if (!project) return context;
  return { ...context, projects: new Map([...context.projects, [project.id, project]]) };
}
