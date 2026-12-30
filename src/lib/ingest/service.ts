/**
 * `POST /api/webhooks/ingest` — docs/02 §2.
 *
 * `handleIngest` is the whole route: it owns auth, the body cap, validation,
 * idempotency, resolution and the writes, and returns a plain status + body so
 * it can be unit-tested against an in-memory repository. The route handler in
 * `src/app/api/webhooks/ingest/route.ts` only builds the dependencies, maps the
 * result onto a `NextResponse` and logs one line.
 */
import {
  MAX_BODY_BYTES,
  type ErrorEnvelope,
  type IngestApprovalRequest,
  type IngestEnvelope,
  type IngestNote,
  type IngestResponse,
  type IngestTaskCreate,
  type IngestTaskUpdate,
  ingestEnvelopeSchema,
} from "@/lib/contracts";
import { ApiError, toApiError, validationError } from "@/lib/auth/errors";
import { hasScope, type ApiKeyLookup, type VerifiedApiKey } from "@/lib/auth/api-keys";
import { authenticateKey, type KeyThrottle } from "@/lib/auth/key-throttle";
import { keyAgent } from "@/lib/agents/key-agent";
import {
  externalRefNotYours,
  externalRefTaken,
  isExternalRefTaken,
  notTaskOwner,
  ownsTask,
} from "@/lib/agents/task-owner";
import { sha256Hex } from "@/lib/crypto/hash";
import type { Json } from "@/lib/db/types";
import { readCappedBody } from "@/lib/security/read-body";
import { refuseShownAmounts, type ShownAmounts } from "@/lib/money/guard";

import {
  isUniqueViolation,
  type AgentRef,
  type IngestRepository,
  type IngestTaskRow,
  type TaskInsert,
  type TaskUpdate,
} from "./repository";

export interface IngestDeps {
  repo: IngestRepository;
  /** `api_keys` lookup by `sha256(key)` — docs/02 §1.2. */
  lookupApiKey: ApiKeyLookup;
  now: () => Date;
  /** Request limits per key and address, shared with the Agent API. Absent = none (unit tests). */
  throttle?: KeyThrottle;
  /** The amounts Atlas was given lately, which it may not write into a task or a note. */
  money?: ShownAmounts;
}

/** One structured log line per request. */
export interface IngestLog {
  route: "ingest";
  status: number;
  /** Envelope `type`, or `null` when the body never parsed. */
  type: IngestEnvelope["type"] | null;
  /** `api_keys.name`, never the key itself. */
  source: string | null;
  task_id: string | null;
  replayed: boolean;
  error: string | null;
}

export interface IngestOutcome {
  status: number;
  body: IngestResponse | ErrorEnvelope;
  /** `Retry-After` on a 429. */
  headers?: Record<string, string>;
  log: IngestLog;
}

/** `tasks.origin` for everything that arrives over the webhook (docs/01 §3). */
const INGEST_ORIGIN = "webhook" as const;

/* -------------------------------------------------------------------------- */
/* Entry point                                                                */
/* -------------------------------------------------------------------------- */

export async function handleIngest(deps: IngestDeps, request: Request): Promise<IngestOutcome> {
  let type: IngestEnvelope["type"] | null = null;
  let source: string | null = null;

  try {
    const key = await authenticateKey(request, "ingest", deps);
    source = key.source;

    const raw = await readBody(request);
    await refuseShownAmounts(deps.money, key, raw);
    const envelope = parseEnvelope(raw);
    type = envelope.type;

    // docs/02 §1.2: a verified key bumps `last_used_at`. A failure here must not
    // cost the caller their task, so it is swallowed.
    await touch(deps, key);

    const result = await dispatch(deps, key, envelope, sha256Hex(raw));
    return {
      status: result.status,
      body: result.body,
      log: {
        route: "ingest",
        status: result.status,
        type,
        source,
        task_id: result.body.task_id,
        replayed: "replayed" in result.body,
        error: null,
      },
    };
  } catch (error) {
    const apiError = toApiError(error);
    return {
      status: apiError.status,
      body: apiError.toEnvelope(),
      headers: apiError.headers(),
      log: {
        route: "ingest",
        status: apiError.status,
        type,
        source,
        task_id: null,
        replayed: false,
        error: apiError.code,
      },
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Pipeline steps                                                             */
/* -------------------------------------------------------------------------- */

/** 64 KB cap (docs/02 header), enforced while the body streams in. */
async function readBody(request: Request): Promise<string> {
  const raw = await readCappedBody(request, MAX_BODY_BYTES);
  if (raw === "too_large") throw ApiError.payloadTooLarge();
  if (raw === "unreadable") throw ApiError.invalidRequest("Could not read the request body");
  return raw;
}

function parseEnvelope(raw: string): IngestEnvelope {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw ApiError.invalidRequest("Body is not valid JSON");
  }

  const parsed = ingestEnvelopeSchema.safeParse(json);
  if (!parsed.success) throw validationError(parsed.error);
  return parsed.data;
}

async function touch(deps: IngestDeps, key: VerifiedApiKey): Promise<void> {
  try {
    await deps.repo.touchApiKey(key.id, deps.now().toISOString());
  } catch {
    /* last_used_at is telemetry, not a gate. */
  }
}

interface Handled {
  status: number;
  body: IngestResponse;
}

function dispatch(
  deps: IngestDeps,
  key: VerifiedApiKey,
  envelope: IngestEnvelope,
  bodySha256: string,
): Promise<Handled> {
  switch (envelope.type) {
    case "task.create":
      return handleTaskCreate(deps, key, envelope, bodySha256);
    case "task.update":
      return handleTaskUpdate(deps, key, envelope, bodySha256);
    case "approval.request":
      return handleApprovalRequest(deps, key, envelope, bodySha256);
    case "note":
      return handleNote(deps, key, envelope, bodySha256);
  }
}

/* -------------------------------------------------------------------------- */
/* task.create                                                                */
/* -------------------------------------------------------------------------- */

async function handleTaskCreate(
  deps: IngestDeps,
  key: VerifiedApiKey,
  envelope: IngestTaskCreate,
  bodySha256: string,
): Promise<Handled> {
  const replay = await checkReplay(deps, envelope.idempotency_key, bodySha256);
  if (replay) return replay;

  const input = envelope.task;
  if (input.external_ref !== undefined) await requireFreeRef(deps, key, input.external_ref);
  const parent = input.parent_task_id ? await requireTaskById(deps, input.parent_task_id) : null;
  const project = input.project ? await requireProject(deps, input.project) : null;
  const agent = input.assignee ? await requireAgent(deps, input.assignee) : null;

  // No explicit project → inherit the parent's, else the task lands in the inbox.
  const projectId = project ? project.id : (parent?.project_id ?? null);

  if (input.priority === "urgent" || input.is_ai_blocker) deps.throttle?.interrupt(key.id);

  const row: TaskInsert = {
    project_id: projectId,
    parent_task_id: parent?.id ?? null,
    title: input.title,
    description_md: input.description_md,
    // `inbox` is torrelume's own status for an unfiled task (docs/01 §2, docs/02 §2).
    status: projectId === null ? "inbox" : "todo",
    priority: input.priority,
    is_ai_blocker: input.is_ai_blocker,
    assignee_type: agent ? assigneeTypeFor(agent) : "unassigned",
    assignee_id: agent?.id ?? null,
    origin: INGEST_ORIGIN,
    source: key.source,
    external_ref: input.external_ref ?? null,
    idempotency_key: envelope.idempotency_key ?? null,
    deadline_at: input.deadline_at ?? null,
    metadata: input.metadata as Json,
  };

  const task = await insertTaskIdempotently(deps, row, envelope.idempotency_key, bodySha256);
  if ("body" in task) return task;

  // `external_ref` and `tasks_any` say who put the card there (`src/lib/hermes/card.ts`).
  const keyAgentId = keyAgent(key, await deps.repo.listAgents())?.id ?? null;
  await deps.repo.insertEvent({
    task_id: task.id,
    type: "created",
    actor: key.source,
    payload: {
      via: "ingest",
      key_agent_id: keyAgentId,
      envelope: envelope.type,
      body_sha256: bodySha256,
      idempotency_key: envelope.idempotency_key ?? null,
      external_ref: input.external_ref ?? null,
      ...(input.external_ref !== undefined && hasScope(key, "tasks:any")
        ? { tasks_any: true }
        : {}),
      priority: input.priority,
      is_ai_blocker: input.is_ai_blocker,
    },
  });

  return { status: 201, body: { task_id: task.id } };
}

function assigneeTypeFor(agent: AgentRef): "ai" | "human" {
  return agent.kind === "ai" ? "ai" : "human";
}

/* -------------------------------------------------------------------------- */
/* task.update                                                                */
/* -------------------------------------------------------------------------- */

async function handleTaskUpdate(
  deps: IngestDeps,
  key: VerifiedApiKey,
  envelope: IngestTaskUpdate,
  bodySha256: string,
): Promise<Handled> {
  // ADR-0012 — a retried update under the same key is a replay, not a second write.
  const replay = await checkReplay(deps, envelope.idempotency_key, bodySha256);
  if (replay) return replay;

  const task = await resolveTarget(deps, envelope);
  await requireOwnTask(deps, key, task, "update");
  const { patch } = envelope;
  if (patch.priority === "urgent") deps.throttle?.interrupt(key.id);

  const columns: TaskUpdate = {};
  if (patch.status !== undefined) columns.status = patch.status;
  if (patch.priority !== undefined) columns.priority = patch.priority;
  if (patch.result_md !== undefined) columns.result_md = patch.result_md;
  if (patch.deadline_at !== undefined) columns.deadline_at = patch.deadline_at;

  const changed = Object.keys(columns);
  if (changed.length > 0) {
    await deps.repo.updateTask(task.id, columns);
  }

  // The `tasks_log_status_change` trigger (docs/01 §4) also records status moves,
  // but it cannot see the API key, so it attributes them to `system`. This event
  // is the one that carries the actor.
  await deps.repo.insertEvent({
    task_id: task.id,
    type: "update",
    actor: key.source,
    payload: {
      via: "ingest",
      envelope: envelope.type,
      // The receipt `findReplay` reads for a later retry of this update.
      body_sha256: bodySha256,
      idempotency_key: envelope.idempotency_key ?? null,
      fields: changed,
      ...(patch.status === undefined ? {} : { status: patch.status }),
      ...(patch.priority === undefined ? {} : { priority: patch.priority }),
      ...(patch.deadline_at === undefined ? {} : { deadline_at: patch.deadline_at }),
      has_result: patch.result_md !== undefined,
    },
  });

  if (patch.progress_note_md !== undefined) {
    await deps.repo.insertEvent({
      task_id: task.id,
      type: "comment",
      actor: key.source,
      payload: { via: "ingest", note_md: patch.progress_note_md },
    });
  }

  return { status: 200, body: { task_id: task.id } };
}

/* -------------------------------------------------------------------------- */
/* approval.request                                                           */
/* -------------------------------------------------------------------------- */

async function handleApprovalRequest(
  deps: IngestDeps,
  key: VerifiedApiKey,
  envelope: IngestApprovalRequest,
  bodySha256: string,
): Promise<Handled> {
  const replay = await checkReplay(deps, envelope.idempotency_key, bodySha256);
  if (replay) return replay;

  // The reference is optional here: an agent may ask before it has a task.
  const blocked =
    envelope.task_id || envelope.external_ref ? await resolveTarget(deps, envelope) : null;
  // The owner's answer resumes the blocked task's worker card (`src/lib/hermes/resume.ts`), so a
  // key may only ask on a task of its own.
  if (blocked !== null) await requireOwnTask(deps, key, blocked, "approval");
  deps.throttle?.interrupt(key.id);
  const projectId = blocked?.project_id ?? null;

  const row: TaskInsert = {
    project_id: projectId,
    parent_task_id: blocked?.id ?? null,
    title: approvalTitle(envelope.question),
    description_md: envelope.context_md,
    status: projectId === null ? "inbox" : "todo",
    priority: envelope.priority,
    is_ai_blocker: true,
    assignee_type: "admin",
    origin: INGEST_ORIGIN,
    source: key.source,
    // Never a card id on the question itself: the answer resumes the blocked task's card, found
    // through `parent_task_id`, and a card stays on one task.
    external_ref: null,
    idempotency_key: envelope.idempotency_key ?? null,
    deadline_at: envelope.deadline_at ?? null,
  };
  const agent = keyAgent(key, await deps.repo.listAgents());

  // One transaction via `ingest_approval_request` (ADR-0012). A failure mid-create can
  // no longer leave a task with no approval and no replay receipt.
  try {
    const ids = await deps.repo.insertApprovalRequest({
      task: row,
      requestedBy: { keyId: key.id, agentId: agent?.id ?? null },
      question: envelope.question,
      options: envelope.options,
      createdEvent: {
        actor: key.source,
        payload: {
          via: "ingest",
          envelope: envelope.type,
          body_sha256: bodySha256,
          idempotency_key: envelope.idempotency_key ?? null,
          options: envelope.options,
          blocked_task_id: blocked?.id ?? null,
        },
      },
      blocked:
        blocked === null
          ? null
          : {
              taskId: blocked.id,
              actor: key.source,
              payload: { via: "ingest", question: envelope.question },
            },
    });

    return { status: 201, body: { task_id: ids.taskId, approval_id: ids.approvalId } };
  } catch (error) {
    // A concurrent duplicate loses the `tasks.idempotency_key` race inside the transaction; return
    // the same replay the non-atomic path did, instead of a 500.
    if (envelope.idempotency_key && isUniqueViolation(error)) {
      const replay = await deps.repo.findReplay(envelope.idempotency_key);
      if (replay) return replayOutcome(replay, bodySha256, envelope.idempotency_key);
    }
    throw error;
  }
}

/** `tasks.title` is capped at 200 chars; the full question lives on the approval row. */
function approvalTitle(question: string): string {
  const flat = question.trim().replace(/\s+/g, " ");
  return flat.length <= 200 ? flat : `${flat.slice(0, 199)}…`;
}

/* -------------------------------------------------------------------------- */
/* note                                                                       */
/* -------------------------------------------------------------------------- */

async function handleNote(
  deps: IngestDeps,
  key: VerifiedApiKey,
  envelope: IngestNote,
  bodySha256: string,
): Promise<Handled> {
  // ADR-0012 — a retried note under the same key must not become two comments.
  const replay = await checkReplay(deps, envelope.idempotency_key, bodySha256);
  if (replay) return replay;

  const task = await resolveTarget(deps, envelope);
  await requireOwnTask(deps, key, task, "update");
  await deps.repo.insertEvent({
    task_id: task.id,
    type: "comment",
    actor: key.source,
    payload: {
      via: "ingest",
      envelope: envelope.type,
      body_sha256: bodySha256,
      idempotency_key: envelope.idempotency_key ?? null,
      note_md: envelope.note_md,
    },
  });
  return { status: 200, body: { task_id: task.id } };
}

/* -------------------------------------------------------------------------- */
/* Shared resolution                                                          */
/* -------------------------------------------------------------------------- */

interface TargetRef {
  task_id?: string | undefined;
  external_ref?: string | undefined;
}

/** `task_id` wins over `external_ref`; at least one is required (docs/02 §2). */
async function resolveTarget(deps: IngestDeps, ref: TargetRef): Promise<IngestTaskRow> {
  if (ref.task_id) return requireTaskById(deps, ref.task_id);
  if (ref.external_ref) {
    const found = await deps.repo.findTaskByExternalRef(ref.external_ref);
    if (!found) throw ApiError.notFound(`No task with external_ref '${ref.external_ref}'`);
    return found;
  }
  throw ApiError.invalidRequest("One of task_id or external_ref is required");
}

/**
 * `agent:act` covers updates and comments, which that scope can already make through the Agent API;
 * it does not let a key put its question on somebody else's blocked worker.
 */
async function requireOwnTask(
  deps: IngestDeps,
  key: VerifiedApiKey,
  task: IngestTaskRow,
  action: "update" | "approval",
): Promise<void> {
  if (action === "update" && hasScope(key, "agent:act")) return;
  if (!ownsTask(key, task, await deps.repo.listAgents())) throw notTaskOwner();
}

/**
 * A worker card id already on somebody else's task cannot be claimed by a new one: lookups by
 * `external_ref` take the newest task, so the claim would steal its status updates and its answers.
 */
async function requireFreeRef(
  deps: IngestDeps,
  key: VerifiedApiKey,
  externalRef: string,
): Promise<void> {
  const holder = await deps.repo.findTaskByExternalRef(externalRef);
  if (holder !== null && !ownsTask(key, holder, await deps.repo.listAgents())) {
    throw externalRefNotYours(externalRef);
  }
}

async function requireTaskById(deps: IngestDeps, id: string): Promise<IngestTaskRow> {
  const found = await deps.repo.findTaskById(id);
  if (!found) throw ApiError.notFound(`No task with id '${id}'`);
  return found;
}

/**
 * `project` is a slug or a uuid. An omitted project means the inbox (docs/02 §2);
 * a project the caller *named* but that does not exist is a caller error, not a
 * silent demotion to the inbox, so it is a 404.
 */
async function requireProject(deps: IngestDeps, ref: string) {
  const project = await deps.repo.findProject(ref);
  if (!project) throw ApiError.notFound(`No project '${ref}'`);
  return project;
}

async function requireAgent(deps: IngestDeps, slug: string): Promise<AgentRef> {
  const agent = await deps.repo.findAgentBySlug(slug);
  if (!agent) throw ApiError.notFound(`No agent '${slug}'`);
  return agent;
}

/* -------------------------------------------------------------------------- */
/* Idempotency                                                                */
/* -------------------------------------------------------------------------- */

/**
 * 200 + `replayed: true` for an identical body, 409 for the same key with a
 * different body (docs/02 header), `null` when the key has not been seen.
 */
async function checkReplay(
  deps: IngestDeps,
  idempotencyKey: string | undefined,
  bodySha256: string,
): Promise<Handled | null> {
  if (!idempotencyKey) return null;
  const replay = await deps.repo.findReplay(idempotencyKey);
  return replay ? replayOutcome(replay, bodySha256, idempotencyKey) : null;
}

function replayOutcome(
  replay: { taskId: string; bodySha256: string | null; approvalId: string | null },
  bodySha256: string,
  idempotencyKey: string,
): Handled {
  if (replay.bodySha256 !== null && replay.bodySha256 !== bodySha256) {
    throw ApiError.conflict(`idempotency_key '${idempotencyKey}' was used with a different body`, {
      task_id: replay.taskId,
    });
  }
  return {
    status: 200,
    body: {
      task_id: replay.taskId,
      ...(replay.approvalId === null ? {} : { approval_id: replay.approvalId }),
      replayed: true,
    },
  };
}

/**
 * Inserts the task, turning the `tasks.idempotency_key` unique violation raised
 * by a concurrent duplicate into the same replay answer the first caller got.
 */
async function insertTaskIdempotently(
  deps: IngestDeps,
  row: TaskInsert,
  idempotencyKey: string | undefined,
  bodySha256: string,
): Promise<IngestTaskRow | Handled> {
  try {
    return await deps.repo.insertTask(row);
  } catch (error) {
    if (isExternalRefTaken(error)) throw externalRefTaken(row.external_ref ?? "");
    if (!idempotencyKey || !isUniqueViolation(error)) throw error;
    const replay = await deps.repo.findReplay(idempotencyKey);
    if (!replay) throw error;
    return replayOutcome(replay, bodySha256, idempotencyKey);
  }
}
