/**
 * The PostgREST implementation of `IngestRepository`.
 *
 * The client is passed in (service-role, RLS bypassed — docs/01 §5) so this
 * module never reaches for environment variables and stays importable from a
 * test that supplies a stub client.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Json } from "@/lib/db/types";

import {
  looksLikeUuid,
  type AgentRef,
  type ApprovalRequestIds,
  type IngestReplay,
  type IngestRepository,
  type IngestTaskRow,
  type ProjectRef,
  type TaskEventInsert,
  type TaskInsert,
  type TaskUpdate,
} from "./repository";

/** Columns of `tasks` that `IngestTaskRow` needs. */
const TASK_COLUMNS =
  "id, project_id, parent_task_id, status, external_ref, idempotency_key, source, assignee_id";
const AGENT_COLUMNS = "id, slug, kind, hermes_profile";

/** Supabase returns `{ data, error }`; anything in `error` is thrown so the route can log it. */
function unwrap<T>(result: { data: T; error: { message: string; code?: string } | null }): T {
  if (result.error) {
    const error = new Error(`supabase: ${result.error.message}`) as Error & { code?: string };
    if (result.error.code !== undefined) error.code = result.error.code;
    throw error;
  }
  return result.data;
}

/** `.single()` / `.insert().select()` must return a row; a null here is a bug, not a 404. */
function unwrapRow<T>(
  result: { data: T | null; error: { message: string; code?: string } | null },
  what: string,
): T {
  const data = unwrap(result);
  if (data === null) throw new Error(`supabase: ${what} returned no row`);
  return data;
}

function unwrapRows<T>(result: {
  data: T[] | null;
  error: { message: string; code?: string } | null;
}): T[] {
  return unwrap(result) ?? [];
}

export function createSupabaseIngestRepository(client: SupabaseClient<Database>): IngestRepository {
  return {
    async touchApiKey(id, at) {
      unwrap(await client.from("api_keys").update({ last_used_at: at }).eq("id", id));
    },

    async findProject(ref): Promise<ProjectRef | null> {
      const column = looksLikeUuid(ref) ? "id" : "slug";
      return unwrap(await client.from("projects").select("id, slug").eq(column, ref).maybeSingle());
    },

    async findAgentBySlug(slug): Promise<AgentRef | null> {
      return unwrap(
        await client.from("agents").select(AGENT_COLUMNS).eq("slug", slug).maybeSingle(),
      );
    },

    async listAgents(): Promise<AgentRef[]> {
      return unwrapRows(await client.from("agents").select(AGENT_COLUMNS));
    },

    async findTaskById(id): Promise<IngestTaskRow | null> {
      return unwrap(
        await client
          .from("tasks")
          .select(TASK_COLUMNS)
          .eq("id", id)
          .is("deleted_at", null)
          .maybeSingle(),
      );
    },

    async findTaskByExternalRef(externalRef): Promise<IngestTaskRow | null> {
      // One source may put its own id on several tasks; the newest one wins.
      const rows = unwrapRows(
        await client
          .from("tasks")
          .select(TASK_COLUMNS)
          .eq("external_ref", externalRef)
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .limit(1),
      );
      return rows[0] ?? null;
    },

    async findReplay(idempotencyKey): Promise<IngestReplay | null> {
      const task = unwrap(
        await client.from("tasks").select("id").eq("idempotency_key", idempotencyKey).maybeSingle(),
      );

      if (task) {
        const events = unwrapRows(
          await client
            .from("task_events")
            .select("payload")
            .eq("task_id", task.id)
            .eq("type", "created")
            .order("id", { ascending: true })
            .limit(1),
        );
        const approval = unwrapRows(
          await client.from("approvals").select("id").eq("task_id", task.id).limit(1),
        );

        return {
          taskId: task.id,
          bodySha256: readBodySha(events[0]?.payload),
          approvalId: approval[0]?.id ?? null,
        };
      }

      // ADR-0012 — `task.update`/`note` write the key on their event, so a retry is found
      // there rather than on a task row. Newest first, in case a key was somehow reused.
      const receipts = unwrapRows(
        await client
          .from("task_events")
          .select("task_id, payload")
          .eq("payload->>idempotency_key", idempotencyKey)
          .order("id", { ascending: false })
          .limit(1),
      );
      const receipt = receipts[0];
      if (!receipt) return null;
      return {
        taskId: receipt.task_id,
        bodySha256: readBodySha(receipt.payload),
        approvalId: null,
      };
    },

    async insertTask(row: TaskInsert): Promise<IngestTaskRow> {
      return unwrapRow(
        await client.from("tasks").insert(row).select(TASK_COLUMNS).single(),
        "tasks.insert",
      );
    },

    async updateTask(id, patch: TaskUpdate): Promise<IngestTaskRow> {
      return unwrapRow(
        await client.from("tasks").update(patch).eq("id", id).select(TASK_COLUMNS).single(),
        "tasks.update",
      );
    },

    async insertEvent(row: TaskEventInsert) {
      unwrap(await client.from("task_events").insert(row));
    },

    async insertApprovalRequest(input): Promise<ApprovalRequestIds> {
      // One `security definer` transaction (migration 20260918000033). The RPC is not in
      // the generated types yet, so the client is narrowed to its untyped `rpc` for this call.
      const rpc = client as unknown as {
        rpc: (
          name: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: unknown; error: { code?: string; message: string } | null }>;
      };

      const { data, error } = await rpc.rpc("ingest_approval_request", {
        p_task: {
          ...input.task,
          requested_by_key_id: input.requestedBy.keyId,
          requested_by_agent_id: input.requestedBy.agentId,
        },
        p_question: input.question,
        p_options: input.options,
        p_created_actor: input.createdEvent.actor,
        p_created_payload: input.createdEvent.payload,
        p_blocked_task_id: input.blocked?.taskId ?? null,
        p_blocked_actor: input.blocked?.actor ?? null,
        p_blocked_payload: input.blocked?.payload ?? null,
      });

      // Thrown, not swallowed: the unique-violation `code` is how the service turns a race into a
      // replay (`isUniqueViolation`).
      if (error !== null) throw error;

      const result = data as { task_id: string; approval_id: string };
      return { taskId: result.task_id, approvalId: result.approval_id };
    },
  };
}

/** The create event carries `body_sha256`; anything else means "no receipt stored". */
function readBodySha(payload: Json | undefined): string | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const value = payload["body_sha256"];
  return typeof value === "string" ? value : null;
}
