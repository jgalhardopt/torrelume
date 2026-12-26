import type { Enums } from "@/lib/db/types";

/**
 * Who "the owner" is in `agents`, and when a task is theirs. One rule for every reader:
 *
 *   - the owner's row is the human agent with the reserved slug (`OWNER_SLUG`, created with the
 *     install). Only an install without it falls back to its oldest `kind = 'human'` row: age alone
 *     would pick a teammate whenever the owner's row was added later;
 *   - a task is assigned to the owner when `assignee_type` is `admin` (approval requests, which
 *     carry no `assignee_id`), or `human` with the owner's row as `assignee_id` (the assignee
 *     list, the Agent API and ingest all write that).
 *
 * Writers need no change: nothing has to store `admin` for a task the owner is picked for.
 */
export const OWNER_SLUG = "owner";

export interface OwnerCandidate {
  readonly id: string;
  readonly slug: string;
  readonly kind: Enums<"agent_kind">;
  readonly created_at: string;
}

export function ownerAgent<T extends OwnerCandidate>(agents: readonly T[]): T | null {
  const humans = agents.filter((agent) => agent.kind === "human");
  const reserved = humans.find((agent) => agent.slug === OWNER_SLUG);
  if (reserved !== undefined) return reserved;
  return humans.reduce<T | null>((oldest, agent) => {
    if (oldest === null) return agent;
    const difference = Date.parse(agent.created_at) - Date.parse(oldest.created_at);
    // Rows of one insert share a timestamp: the id keeps the answer stable.
    return difference < 0 || (difference === 0 && agent.id < oldest.id) ? agent : oldest;
  }, null);
}

export interface AssignedTask {
  readonly assignee_type: Enums<"assignee_type">;
  readonly assignee_id: string | null;
}

/** `ownerAgentId` is `ownerAgent(agents)?.id ?? null`; null leaves only the `admin` rows. */
export function isAssignedToOwner(task: AssignedTask, ownerAgentId: string | null): boolean {
  if (task.assignee_type === "admin") return true;
  return (
    task.assignee_type === "human" && ownerAgentId !== null && task.assignee_id === ownerAgentId
  );
}
