import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/db/types";
import { adminEmailOrUndefined } from "@/lib/supabase/env";
import { isAdminEmail } from "@/lib/supabase/routing";

import { moneyReadSchema, writtenAmounts, type AgentMoneyStore } from "./money";

type Client = SupabaseClient<Database>;

/** Who is asking Atlas. In this release that is the owner, and nobody when there is no such profile. */
async function asker(client: Client): Promise<string | null> {
  const { data, error } = await client.from("profiles").select("id, email").eq("role", "admin");
  if (error !== null) throw new Error("money: could not read who is asking");
  const owner = adminEmailOrUndefined();
  return (data ?? []).find((row) => isAdminEmail(row.email, owner))?.id ?? null;
}

/**
 * The definer functions of migration 163. The service role has no right on the money tables, so
 * this module cannot read them for nobody.
 */
export function createSupabaseMoneyStore(client: Client): AgentMoneyStore {
  return {
    async read(keyId, projectId) {
      const person = await asker(client);
      if (person === null) return { ok: false, reason: "no_person" };
      const { data, error } = await client.rpc("atlas_money_read", {
        p_key_id: keyId,
        p_person: person,
        ...(projectId === null ? {} : { p_project: projectId }),
      });
      if (error !== null) throw new Error("money: read failed");
      const parsed = moneyReadSchema.safeParse(data);
      if (!parsed.success) throw new Error("money: unexpected answer");
      if (parsed.data.ok) {
        // The database notes the amounts of the columns; the ones in a note or a label are found here.
        // If they cannot be noted, Atlas does not get the answer.
        const written = writtenAmounts(parsed.data.projects);
        if (written.length > 0) {
          const noted = await client.rpc("atlas_money_remember", {
            p_key_id: keyId,
            p_person: person,
            p_amounts: written,
          });
          if (noted.error !== null) throw new Error("money: could not note the amounts");
        }
      }
      return parsed.data;
    },

    async recent(keyId) {
      const { data, error } = await client.rpc("atlas_money_recent", { p_key_id: keyId });
      if (error !== null || data === null) throw new Error("money: recent amounts unreadable");
      return data.map(Number);
    },
  };
}
