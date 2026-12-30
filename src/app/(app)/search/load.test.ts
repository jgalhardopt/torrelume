/**
 * @vitest-environment node
 *
 * Pesquisa: a failed read is `{ ok: false }`; no match is `{ ok: true }` with empty groups.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { Database } from "@/lib/db/types";

import { search } from "./load";

type Reply = { data: unknown[] | null; error: { message: string } | null };

function client(replies: Readonly<Record<string, Reply>>): SupabaseClient<Database> {
  return {
    from(table: string) {
      const reply = replies[table] ?? { data: [], error: null };
      const builder: Record<string, unknown> = {
        then: (resolve: (value: Reply) => unknown) => Promise.resolve(reply).then(resolve),
      };
      for (const method of ["select", "ilike", "is", "limit", "in"])
        builder[method] = () => builder;
      return builder;
    },
  } as unknown as SupabaseClient<Database>;
}

const FAILED: Reply = { data: null, error: { message: "boom" } };

describe("search", () => {
  it("a query that is too short reads nothing and is ok", async () => {
    expect(await search("a", client({ tasks: FAILED }))).toMatchObject({ ok: true });
  });

  it("no match is ok, with empty groups", async () => {
    const outcome = await search("zzzz", client({}));
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.results.tasks).toEqual([]);
  });

  it.each(["projects", "tasks", "project_notes", "boards", "tags"])(
    "a failed %s read is a failure, not 'Sem resultados'",
    async (table) => {
      expect(await search("zzzz", client({ [table]: FAILED }))).toEqual({ ok: false });
    },
  );

  it("a failed project-name read is a failure too", async () => {
    const outcome = await search(
      "zzzz",
      client({ tasks: { data: [{ id: "t", title: "zzzz", project_id: "p" }], error: null } }),
    );
    expect(outcome.ok).toBe(true); // the name read shares the `projects` table reply: ok here
    const failed = await search(
      "zzzz",
      client({
        tasks: { data: [{ id: "t", title: "zzzz", project_id: "p" }], error: null },
        projects: FAILED,
      }),
    );
    expect(failed).toEqual({ ok: false });
  });
});
