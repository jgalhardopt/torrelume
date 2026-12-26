/**
 * In-memory `IngestRepository` for the unit tests.
 *
 * It models only what Postgres guarantees and the service relies on: the
 * `tasks.idempotency_key` unique index, and `created_at`/id ordering. Database
 * triggers (updated_at, lifecycle timestamps, the status audit row — docs/01 §4)
 * are deliberately *not* simulated; the service must not depend on them.
 */
import { guardExternalRef } from "@/lib/agents/external-ref-guard.memory";
import type { Enums, Json } from "@/lib/db/types";

import {
  looksLikeUuid,
  UNIQUE_VIOLATION,
  type AgentRef,
  type IngestReplay,
  type IngestRepository,
  type IngestTaskRow,
  type ProjectRef,
  type TaskEventInsert,
  type TaskInsert,
  type TaskUpdate,
} from "./repository";

export interface MemoryTask extends IngestTaskRow {
  title: string;
  description_md: string;
  priority: Enums<"task_priority">;
  is_ai_blocker: boolean;
  assignee_type: Enums<"assignee_type">;
  assignee_id: string | null;
  origin: Enums<"task_origin">;
  source: string | null;
  deadline_at: string | null;
  result_md: string | null;
  metadata: Json;
}

export interface MemoryEvent {
  id: number;
  task_id: string;
  type: string;
  actor: string;
  payload: Json;
}

export interface MemoryApproval {
  id: string;
  task_id: string;
  question: string;
  options: Json;
  requested_by_key_id: string | null;
  requested_by_agent_id: string | null;
}

export interface MemoryState {
  projects: ProjectRef[];
  agents: AgentRef[];
  tasks: MemoryTask[];
  events: MemoryEvent[];
  approvals: MemoryApproval[];
  touchedKeys: { id: string; at: string }[];
}

export interface MemoryIngestRepository extends IngestRepository {
  state: MemoryState;
  /** Forces the next `insertTask` to fail with the unique violation Postgres raises. */
  failNextInsertWithConflict(): void;
}

export interface MemorySeed {
  projects?: ProjectRef[];
  agents?: AgentRef[];
  tasks?: Partial<MemoryTask>[];
}

let counter = 0;
function nextId(prefix: string): string {
  counter += 1;
  const tail = String(counter).padStart(12, "0");
  return `${prefix}${tail}`;
}

/** Deterministic, uuid-shaped ids so `z.uuid()` response checks pass in tests. */
function newUuid(): string {
  return nextId("00000000-0000-4000-8000-");
}

export function makeMemoryTask(overrides: Partial<MemoryTask> = {}): MemoryTask {
  return {
    id: newUuid(),
    project_id: null,
    parent_task_id: null,
    status: "todo",
    external_ref: null,
    idempotency_key: null,
    title: "task",
    description_md: "",
    priority: "medium",
    is_ai_blocker: false,
    assignee_type: "unassigned",
    assignee_id: null,
    origin: "ui",
    source: null,
    deadline_at: null,
    result_md: null,
    metadata: {},
    ...overrides,
  };
}

function toRow(task: MemoryTask): IngestTaskRow {
  return {
    id: task.id,
    project_id: task.project_id,
    parent_task_id: task.parent_task_id,
    status: task.status,
    external_ref: task.external_ref,
    idempotency_key: task.idempotency_key,
    source: task.source,
    assignee_id: task.assignee_id,
  };
}

function uniqueViolation(): Error & { code: string } {
  const error = new Error("duplicate key value violates unique constraint") as Error & {
    code: string;
  };
  error.code = UNIQUE_VIOLATION;
  return error;
}

export function createMemoryIngestRepository(seed: MemorySeed = {}): MemoryIngestRepository {
  const state: MemoryState = {
    projects: seed.projects ?? [],
    agents: seed.agents ?? [],
    tasks: (seed.tasks ?? []).map((task) => makeMemoryTask(task)),
    events: [],
    approvals: [],
    touchedKeys: [],
  };
  let conflictOnNextInsert = false;

  return {
    state,

    failNextInsertWithConflict() {
      conflictOnNextInsert = true;
    },

    async touchApiKey(id, at) {
      state.touchedKeys.push({ id, at });
    },

    async findProject(ref) {
      const key = looksLikeUuid(ref) ? "id" : "slug";
      return state.projects.find((project) => project[key] === ref) ?? null;
    },

    async findAgentBySlug(slug) {
      return state.agents.find((agent) => agent.slug === slug) ?? null;
    },

    async listAgents() {
      return [...state.agents];
    },

    async findTaskById(id) {
      const task = state.tasks.find((candidate) => candidate.id === id);
      return task ? toRow(task) : null;
    },

    async findTaskByExternalRef(externalRef) {
      const matches = state.tasks.filter((task) => task.external_ref === externalRef);
      const task = matches[matches.length - 1];
      return task ? toRow(task) : null;
    },

    async findReplay(idempotencyKey): Promise<IngestReplay | null> {
      const task = state.tasks.find((candidate) => candidate.idempotency_key === idempotencyKey);
      if (task) {
        const created = state.events.find(
          (event) => event.task_id === task.id && event.type === "created",
        );
        const payload = created?.payload;
        const bodySha256 =
          typeof payload === "object" && payload !== null && !Array.isArray(payload)
            ? typeof payload["body_sha256"] === "string"
              ? payload["body_sha256"]
              : null
            : null;

        const approval = state.approvals.find((candidate) => candidate.task_id === task.id);
        return { taskId: task.id, bodySha256, approvalId: approval?.id ?? null };
      }

      // ADR-0012 — `task.update` and `note` carry the key on their event, not on a task.
      for (let index = state.events.length - 1; index >= 0; index -= 1) {
        const event = state.events[index];
        if (event === undefined) continue;
        const payload = event.payload;
        if (typeof payload !== "object" || payload === null || Array.isArray(payload)) continue;
        if (payload["idempotency_key"] !== idempotencyKey) continue;
        return {
          taskId: event.task_id,
          bodySha256: typeof payload["body_sha256"] === "string" ? payload["body_sha256"] : null,
          approvalId: null,
        };
      }
      return null;
    },

    async insertTask(row: TaskInsert) {
      if (conflictOnNextInsert) {
        conflictOnNextInsert = false;
        throw uniqueViolation();
      }
      if (
        row.idempotency_key != null &&
        state.tasks.some((task) => task.idempotency_key === row.idempotency_key)
      ) {
        throw uniqueViolation();
      }

      const task = makeMemoryTask({
        ...row,
        id: row.id ?? newUuid(),
      } as Partial<MemoryTask>);
      guardExternalRef(state.tasks, task);
      state.tasks.push(task);
      return toRow(task);
    },

    async updateTask(id, patch: TaskUpdate) {
      const task = state.tasks.find((candidate) => candidate.id === id);
      if (!task) throw new Error(`memory repository: no task ${id}`);
      Object.assign(task, patch);
      return toRow(task);
    },

    async insertEvent(row: TaskEventInsert) {
      state.events.push({
        id: state.events.length + 1,
        task_id: row.task_id,
        type: row.type,
        actor: row.actor,
        payload: row.payload ?? {},
      });
    },

    /**
     * The in-memory counterpart of the `ingest_approval_request` RPC. It cannot model a
     * rollback, so it just runs the same inserts in order; the transactional guarantee is proven
     * against real Postgres (the RPC) and documented in the migration.
     */
    async insertApprovalRequest(input) {
      const task = await this.insertTask(input.task);
      const approval: MemoryApproval = {
        id: newUuid(),
        task_id: task.id,
        question: input.question,
        options: [...input.options],
        requested_by_key_id: input.requestedBy.keyId,
        requested_by_agent_id: input.requestedBy.agentId,
      };
      state.approvals.push(approval);

      const createdPayload =
        typeof input.createdEvent.payload === "object" &&
        input.createdEvent.payload !== null &&
        !Array.isArray(input.createdEvent.payload)
          ? { ...(input.createdEvent.payload as Record<string, unknown>), approval_id: approval.id }
          : { approval_id: approval.id };
      await this.insertEvent({
        task_id: task.id,
        type: "created",
        actor: input.createdEvent.actor,
        payload: createdPayload,
      });

      if (input.blocked !== null) {
        const blockedPayload =
          typeof input.blocked.payload === "object" &&
          input.blocked.payload !== null &&
          !Array.isArray(input.blocked.payload)
            ? {
                ...(input.blocked.payload as Record<string, unknown>),
                approval_id: approval.id,
                hitl_task_id: task.id,
              }
            : { approval_id: approval.id, hitl_task_id: task.id };
        await this.insertEvent({
          task_id: input.blocked.taskId,
          type: "comment",
          actor: input.blocked.actor,
          payload: blockedPayload,
        });
      }

      return { taskId: task.id, approvalId: approval.id };
    },
  };
}
