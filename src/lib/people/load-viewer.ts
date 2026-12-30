import "server-only";

import { createClient } from "@/lib/supabase/server";
import type { Person } from "@/lib/supabase/session";

import { accessByProject, OWNER, type PeopleNames, type Viewer } from "./viewer";

/** The viewer of a page, and the names of the people in this install. */
export async function loadViewer(person: Person): Promise<Viewer> {
  const supabase = await createClient();
  if (person.role !== "member") {
    const { data } = await supabase
      .from("agents")
      .select("name, profile_id")
      .not("profile_id", "is", null);
    return { ...OWNER, names: namesOf(data) };
  }
  const [access, people] = await Promise.all([
    supabase.rpc("my_access"),
    supabase.rpc("agent_names"),
  ]);
  // Everything closed is wrong but safe; the page says that its parts are closed, and a reload asks again.
  if (access.error !== null) {
    console.error(`torrelume people: access could not be read — ${access.error.message}`);
  }
  return {
    role: "member",
    id: person.id,
    name: person.name,
    names: namesOf(people.data),
    access: accessByProject(access.data ?? []),
  };
}

const namesOf = (
  rows: readonly { readonly name: string; readonly profile_id: string | null }[] | null,
): PeopleNames =>
  Object.fromEntries(
    (rows ?? []).flatMap(({ name, profile_id }) =>
      profile_id === null ? [] : [[profile_id, name]],
    ),
  );
