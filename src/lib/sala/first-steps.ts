import "server-only";

/**
 * What a new owner has not done yet: the first project, the first task and the first agent key.
 *
 * Read from the tables themselves, so there is nothing to keep in step: a step is done as soon as
 * one row exists, archived, finished and revoked ones included, and an install in use never sees
 * the checklist. Hiding it is a choice of the browser (`FirstSteps`), not a row in the database.
 */
import { createClient } from "@/lib/supabase/server";

export interface FirstStepsDone {
  readonly project: boolean;
  readonly task: boolean;
  readonly key: boolean;
}

/** `null` when every step is done, or when a read failed: a guess would nag somebody who is done. */
export async function loadFirstSteps(): Promise<FirstStepsDone | null> {
  try {
    const supabase = await createClient();
    const [projects, tasks, keys] = await Promise.all([
      supabase.from("projects").select("id").limit(1),
      supabase.from("tasks").select("id").limit(1),
      supabase.from("api_keys").select("id").limit(1),
    ]);
    const error = projects.error ?? tasks.error ?? keys.error;
    if (error !== null) {
      console.error("torrelume control room: failed to read the first steps", error.message);
      return null;
    }
    const done: FirstStepsDone = {
      project: (projects.data ?? []).length > 0,
      task: (tasks.data ?? []).length > 0,
      key: (keys.data ?? []).length > 0,
    };
    return done.project && done.task && done.key ? null : done;
  } catch (error) {
    console.error("torrelume control room: failed to read the first steps", error);
    return null;
  }
}
