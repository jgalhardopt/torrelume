import type { SupabaseClient } from "@supabase/supabase-js";

import type { DbErrorLike } from "@/lib/db/error-message";
import type { Database } from "@/lib/db/types";
import type { Person } from "@/lib/supabase/session";

export interface Assignee {
  readonly id: string;
  readonly kind: Database["public"]["Enums"]["agent_kind"];
}

/**
 * The agents behind these ids. `agents` holds chat ids and worker profiles, so it is closed to other
 * people; the database gives them names and kinds (`agent_names`). Whether a person may assign a
 * task to one of them is the database's decision when the task is written.
 */
export async function listAssignees(
  supabase: SupabaseClient<Database>,
  person: Person,
  ids: readonly string[],
): Promise<{ readonly data: readonly Assignee[]; readonly error: DbErrorLike | null }> {
  if (person.role !== "member") {
    const { data, error } = await supabase
      .from("agents")
      .select("id, kind")
      .in("id", [...ids]);
    return { data: data ?? [], error };
  }
  const { data, error } = await supabase.rpc("agent_names");
  return { data: (data ?? []).filter((agent) => ids.includes(agent.id)), error };
}
