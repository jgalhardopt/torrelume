import type { Person } from "@/lib/supabase/session";

/** Who did it, as history records it: `admin` for the owner, as always, else the person. */
export const actorOf = (person: Person): string =>
  person.role === "member" ? `person:${person.id}` : "admin";
