/**
 * May this task speak for the worker card it names? (security audit E2)
 *
 * `tasks.external_ref` is text that a key wrote: it may also be the id of a card that is nobody's
 * task here, which the ownership checks on writing cannot see. An `unblock` or a `cancel` acts on
 * that card, so it is sent only when the id was recorded
 *
 *   - for a delegation from this app: the owner or an agent handed the task to a worker, and the
 *     bridge reported the card it made through `POST /api/agent/tasks/:id/external-ref`. Each
 *     delegation vouches for one card, the first one reported for it; whoever writes another id over
 *     it later is not the bridge;
 *   - or by a key with `tasks:any`, the scope of the status sync.
 *
 * That a worker's key put an id on a task of its own agent proves nothing: any id fits there.
 * The task's own events say which it was: they are written by the server, never by the caller.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Json } from "@/lib/db/types";

export interface CardEvent {
  readonly type: string;
  readonly actor: string;
  readonly payload: Json;
}

/** The events that matter, newest first. */
export interface CardHistory {
  readonly events: readonly CardEvent[];
}

export interface CardTask {
  readonly external_ref: string | null;
}

const field = (event: CardEvent, name: string): Json | undefined =>
  typeof event.payload === "object" && event.payload !== null && !Array.isArray(event.payload)
    ? event.payload[name]
    : undefined;

/**
 * `delegateToHermes`: the claim on success, the comment with the error code on a failure. A hand-off
 * that timed out counts, because the bridge may have made the card anyway; one that was never sent
 * does not.
 */
const isDelegation = (event: CardEvent): boolean =>
  typeof field(event, "delegated_to") === "string" ||
  (typeof field(event, "agent_id") === "string" &&
    typeof field(event, "code") === "string" &&
    field(event, "code") !== "unconfigured");

/** The card id this event put on the task; a repeated report changes nothing. */
function recordedCard(event: CardEvent): string | null {
  const ref = field(event, "external_ref");
  if (typeof ref !== "string") return null;
  const reported = event.type === "update" && field(event, "via") === "agent-api";
  return reported && field(event, "from") !== ref ? ref : null;
}

/** The cards the task's delegations vouch for: one each. */
function delegatedCards(newestFirst: readonly CardEvent[]): ReadonlySet<string> {
  const events = newestFirst.toReversed();
  const cards = new Set<string>();
  events.forEach((event, at) => {
    if (!isDelegation(event)) return;
    // The bridge answered while the hand-off was still waiting: the delegation noted the card itself.
    const noted = field(event, "card");
    if (typeof noted === "string") {
      cards.add(noted);
      return;
    }
    const next = events.slice(at + 1).findIndex(isDelegation);
    const own = events.slice(at + 1, next === -1 ? undefined : at + 1 + next);
    const after = own.map(recordedCard).find((ref) => ref !== null);
    // A delegation from before `card` was noted: its card may have been reported just before it.
    const before = noted === undefined ? events.slice(0, at).map(recordedCard) : [];
    const card = after ?? before.findLast((ref) => ref !== null);
    if (card) cards.add(card);
  });
  return cards;
}

export function isTrustedCard(task: CardTask, { events }: CardHistory): boolean {
  const ref = task.external_ref;
  if (ref === null || ref === "") return false;
  const bySync = events.some(
    (event) =>
      (event.type === "created" || event.type === "update") &&
      field(event, "external_ref") === ref &&
      field(event, "tasks_any") === true,
  );
  return bySync || delegatedCards(events).has(ref);
}

export async function loadCardHistory(
  client: SupabaseClient<Database>,
  taskId: string,
): Promise<CardHistory> {
  const { data, error } = await client
    .from("task_events")
    .select("type, actor, payload")
    .eq("task_id", taskId)
    .or(
      "type.eq.created,payload->>external_ref.not.is.null,payload->>delegated_to.not.is.null,payload->>code.not.is.null",
    )
    .order("id", { ascending: false })
    .limit(200);
  if (error !== null) throw new Error(`card history: ${error.message}`);
  return { events: data };
}
