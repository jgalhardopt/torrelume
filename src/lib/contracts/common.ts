/**
 * Shared primitives for every torrelume contract (docs/02-API-CONTRACTS.md).
 *
 * Enum schemas are built from `Constants` in `src/lib/db/types.ts`, so a Postgres
 * enum change regenerates the TypeScript union and breaks the build instead of
 * silently drifting from the API contract.
 */
import { z } from "zod";

import { Constants, type Enums, type Json } from "@/lib/db/types";

/** All JSON bodies are capped at 64 KB (docs/02 header). */
export const MAX_BODY_BYTES = 64 * 1024;

/** Rate limits stated in docs/02 §1.4 and §1.5. */
export const RATE_LIMITS = {
  /** Hermes webhook routes, per route. */
  hermesRoutePerMinute: 30,
  /** `/share` and `/api/share`, per IP. */
  sharePerMinutePerIp: 60,
} as const;

/* -------------------------------------------------------------------------- */
/* Enums (mirrored from the database)                                         */
/* -------------------------------------------------------------------------- */

const dbEnums = Constants.public.Enums;

export const taskStatusSchema = z.enum(dbEnums.task_status);
export const taskPrioritySchema = z.enum(dbEnums.task_priority);
export const assigneeTypeSchema = z.enum(dbEnums.assignee_type);
export const taskOriginSchema = z.enum(dbEnums.task_origin);
export const edgeKindSchema = z.enum(dbEnums.edge_kind);
export const approvalDecisionSchema = z.enum(dbEnums.approval_decision);
export const atlasVerdictSchema = z.enum(dbEnums.atlas_verdict);
export const shareScopeSchema = z.enum(dbEnums.share_scope);

export type TaskStatus = Enums<"task_status">;
export type TaskPriority = Enums<"task_priority">;
export type AssigneeType = Enums<"assignee_type">;
export type TaskOrigin = Enums<"task_origin">;
export type EdgeKind = Enums<"edge_kind">;
export type AgentKind = Enums<"agent_kind">;
export type ApprovalDecision = Enums<"approval_decision">;
export type DecidedVia = Enums<"decided_via">;
export type AtlasVerdict = Enums<"atlas_verdict">;
export type ShareScope = Enums<"share_scope">;

/**
 * Statuses an external caller may set. `inbox` is assigned by torrelume itself
 * (a task with no project), so it is not writable over the API (docs/02 §2).
 */
export const writableTaskStatusValues = [
  "todo",
  "in_progress",
  "blocked",
  "review",
  "done",
  "cancelled",
] as const satisfies readonly TaskStatus[];
export const writableTaskStatusSchema = z.enum(writableTaskStatusValues);
export type WritableTaskStatus = z.infer<typeof writableTaskStatusSchema>;

/** Priorities allowed on `approval.request` (docs/02 §2). */
export const approvalPriorityValues = ["urgent", "high"] as const satisfies readonly TaskPriority[];
export const approvalPrioritySchema = z.enum(approvalPriorityValues);
export type ApprovalPriority = z.infer<typeof approvalPrioritySchema>;

/**
 * API-key scopes (docs/02 §1.2). The last two are never implied by another scope:
 *   - `approvals:decide`: answer an approval request on the owner's behalf (never one the same key
 *     or agent filed);
 *   - `tasks:any`: through ingest, change tasks the key neither created nor is assigned to.
 */
export const apiScopeValues = [
  "ingest",
  "agent:read",
  "agent:act",
  "approvals:decide",
  "tasks:any",
] as const;
export const apiScopeSchema = z.enum(apiScopeValues);
export type ApiScope = z.infer<typeof apiScopeSchema>;

/**
 * ADR-0027 A3 — scopes only Atlas's global key may hold (a trigger on `api_keys`,
 * migration 112). Recognised when a key is verified, so the CRM routes check them like any scope;
 * not in `apiScopeValues`, so Definições never offers one on a new key. Migration 121
 * (ADR-0027 A5) adds `contacts:write`: create and edit people, same guard, only with `contacts:read`.
 * Migration 163 (ADR-0032 D5a) adds `money:read`: same guard, switched by the owner.
 */
export const atlasScopeValues = [
  "contacts:read",
  "interactions:write",
  "contacts:write",
  "money:read",
] as const;
export type AtlasScope = (typeof atlasScopeValues)[number];
/** Every scope a verified key can carry: the three above plus Atlas's. */
export const agentScopeSchema = z.enum([...apiScopeValues, ...atlasScopeValues]);
export type AgentScope = z.infer<typeof agentScopeSchema>;

/* -------------------------------------------------------------------------- */
/* Field primitives                                                           */
/* -------------------------------------------------------------------------- */

export const uuidSchema = z.uuid();
/** ISO-8601 UTC, offsets accepted on input (docs/02 header). */
export const isoDatetimeSchema = z.iso.datetime({ offset: true });
export const urlSchema = z.url();

export const jsonSchema: z.ZodType<Json> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonSchema),
    z.record(z.string(), jsonSchema),
  ]),
);

export const metadataSchema = z.record(z.string(), z.unknown());
export type Metadata = z.infer<typeof metadataSchema>;

export const idempotencyKeySchema = z.string().min(8).max(128);

/* -------------------------------------------------------------------------- */
/* Error envelope                                                             */
/* -------------------------------------------------------------------------- */

/** `{ error: { code, message, details? } }` — the shape every handler returns. */
export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    details: z.unknown().optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;
