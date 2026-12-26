/**
 * The database surface `handleIngest` needs.
 *
 * Every write the ingest route performs goes through this interface, so the
 * service stays free of Supabase and the unit tests can run against
 * `createMemoryIngestRepository()`. `supabase-repository.ts` is the real
 * implementation; it is the only file that knows about PostgREST.
 */
import type { Enums, Json, TablesInsert, TablesUpdate } from "@/lib/db/types";

export type TaskInsert = TablesInsert<"tasks">;
export type TaskUpdate = TablesUpdate<"tasks">;
export type TaskEventInsert = TablesInsert<"task_events">;

/**
 * ADR-0012 — everything the atomic `approval.request` create needs. The cross-references
 * the caller cannot know before the inserts (`approval_id`, `hitl_task_id`) are injected by the
 * repository, so the payloads here are the base ones only.
 */
export interface ApprovalRequestInput {
  readonly task: TaskInsert;
  /** Who asks: this key, and every key of this agent, may never decide the request. */
  readonly requestedBy: { readonly keyId: string; readonly agentId: string | null };
  readonly question: string;
  readonly options: readonly string[];
  readonly createdEvent: { readonly actor: string; readonly payload: Json };
  readonly blocked: {
    readonly taskId: string;
    readonly actor: string;
    readonly payload: Json;
  } | null;
}

export interface ApprovalRequestIds {
  readonly taskId: string;
  readonly approvalId: string;
}

/** The `tasks` columns the ingest pipeline reads back. */
export interface IngestTaskRow {
  id: string;
  project_id: string | null;
  parent_task_id: string | null;
  status: Enums<"task_status">;
  external_ref: string | null;
  idempotency_key: string | null;
  /** The name of the key (or `agent:<slug>`) that created the task; null for the app itself. */
  source: string | null;
  assignee_id: string | null;
}

export interface ProjectRef {
  id: string;
  slug: string;
}

export interface AgentRef {
  id: string;
  slug: string;
  kind: Enums<"agent_kind">;
  hermes_profile: string | null;
}

/**
 * What a previous call under the same `idempotency_key` produced.
 * `bodySha256` comes from the `created` event payload written at the time, and
 * is what turns a re-send into either a 200 replay or a 409 (docs/02 header).
 */
export interface IngestReplay {
  taskId: string;
  bodySha256: string | null;
  approvalId: string | null;
}

export interface IngestRepository {
  /** `api_keys.last_used_at` bump (docs/02 §1.2). Best effort — never fatal. */
  touchApiKey(id: string, at: string): Promise<void>;
  /** `project` is a uuid or a slug (docs/02 §2). */
  findProject(ref: string): Promise<ProjectRef | null>;
  findAgentBySlug(slug: string): Promise<AgentRef | null>;
  listAgents(): Promise<AgentRef[]>;
  findTaskById(id: string): Promise<IngestTaskRow | null>;
  findTaskByExternalRef(externalRef: string): Promise<IngestTaskRow | null>;
  findReplay(idempotencyKey: string): Promise<IngestReplay | null>;
  insertTask(row: TaskInsert): Promise<IngestTaskRow>;
  updateTask(id: string, patch: TaskUpdate): Promise<IngestTaskRow>;
  insertEvent(row: TaskEventInsert): Promise<void>;
  /**
   * Create the HITL task, its approval and its events in one transaction. A duplicate
   * `idempotency_key` must reject (the service turns that into a replay).
   */
  insertApprovalRequest(input: ApprovalRequestInput): Promise<ApprovalRequestIds>;
}

/** Postgres unique-violation, raised when two replays race on `idempotency_key`. */
export const UNIQUE_VIOLATION = "23505";

export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION
  );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Decides whether a `project` reference is a uuid or a slug (docs/02 §2). */
export function looksLikeUuid(value: string): boolean {
  return UUID_RE.test(value);
}
