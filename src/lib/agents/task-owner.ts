/**
 * Whose task is it, for a global API key (docs/02 §1.2). One rule for every route that writes a task
 * by reference or puts a worker card on one:
 *
 *   - the key created it (`tasks.source` is the key's name, or `agent:<slug>` of its agent over MCP);
 *   - the key's own agent is assigned to it;
 *   - or the key holds `tasks:any` (a status sync, a reviewer).
 *
 * `/api/mcp` applies the same rule in SQL (046, 121). The database is the authority for who holds a
 * card: `tasks_external_ref_guard` (121) refuses the second of two racing writes, which
 * `isExternalRefTaken` recognises.
 */
import { hasScope, type VerifiedApiKey } from "@/lib/auth/api-keys";
import { ApiError } from "@/lib/auth/errors";

import { keyAgent, type KeyAgentCandidate } from "./key-agent";

export interface OwnedTask {
  readonly source: string | null;
  readonly assignee_id: string | null;
}

export function ownsTask(
  key: VerifiedApiKey,
  task: OwnedTask,
  agents: readonly KeyAgentCandidate[],
): boolean {
  if (hasScope(key, "tasks:any") || task.source === key.source) return true;
  const agent = keyAgent(key, agents);
  if (agent === null) return false;
  return task.assignee_id === agent.id || task.source === `agent:${agent.slug}`;
}

const REQUIRED = { reason: "not_task_owner", required: "tasks:any" } as const;

export const notTaskOwner = (): ApiError =>
  ApiError.forbidden(
    "This key can only change tasks it created or its agent is assigned to; scope 'tasks:any' lifts that",
    REQUIRED,
  );

/** The ref is on somebody else's live task: seen before writing. */
export const externalRefNotYours = (externalRef: string): ApiError =>
  ApiError.forbidden(`external_ref '${externalRef}' belongs to a task of another key`, REQUIRED);

/** The ref is on another live task: said by the database, whoever asks. */
export const externalRefTaken = (externalRef: string): ApiError =>
  ApiError.conflict(`external_ref '${externalRef}' is already on another live task`, {
    reason: "external_ref_taken",
  });

/** The refusal of `tasks_external_ref_guard`; PostgREST passes the constraint name in the text only. */
export function isExternalRefTaken(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return (
    code === "23505" && typeof message === "string" && message.includes("tasks_external_ref_live")
  );
}
