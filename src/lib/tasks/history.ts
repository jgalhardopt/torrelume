import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Json } from "@/lib/db/types";
import { actorOf } from "@/lib/people/actor";
import type { Person } from "@/lib/supabase/session";

export interface TaskEvent {
  readonly taskId: string;
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** What `person_task_event` takes. A change of status, and the bin, are written by the database itself. */
const FOR_PEOPLE: ReadonlySet<string> = new Set(["created", "update", "comment"]);

/**
 * Appends to the history of tasks. The owner's session writes the rows; another person's goes through
 * `person_task_event`, which takes the author from the session and keeps only what it knows, because an
 * event can vouch for a worker's card (ADR-0031).
 *
 * A failed event must not fail the change that already committed (the screen would take back what the
 * database kept), so it is reported and swallowed.
 */
export async function recordTaskEvents(
  supabase: SupabaseClient<Database>,
  person: Person,
  events: readonly TaskEvent[],
): Promise<void> {
  if (events.length === 0) return;
  if (person.role !== "member") {
    const rows = events.map(({ taskId, type, payload }) => ({
      task_id: taskId,
      type,
      actor: actorOf(person),
      payload: { via: "ui", ...payload } as Json,
    }));
    const [only] = rows;
    const { error } = await supabase
      .from("task_events")
      .insert(rows.length === 1 && only !== undefined ? only : rows);
    if (error !== null)
      console.error(`torrelume tasks: task_events insert failed — ${error.message}`);
    return;
  }
  const own = events.filter((event) => FOR_PEOPLE.has(event.type));
  const answers = await Promise.all(
    own.map(({ taskId, type, payload }) =>
      supabase.rpc("person_task_event", {
        p_task_id: taskId,
        p_type: type,
        p_payload: payload as Json,
      }),
    ),
  );
  for (const { error } of answers) {
    if (error !== null)
      console.error(`torrelume tasks: person_task_event failed — ${error.message}`);
  }
}
