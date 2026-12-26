/**
 * @vitest-environment node
 *
 * A failed read is `{ ok: false }`, an empty one is `{ ok: true }` with zeros.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { Database } from "@/lib/db/types";
import { answerPage, newPagedQuery, trackPaging } from "@/test/paged-table";

import { loadAnalytics } from "./load";

type Reply = { data: unknown[] | null; error: { message: string } | null };

/** A query builder that is every method and, awaited, the table's reply. */
function client(replies: Readonly<Record<string, Reply>>): SupabaseClient<Database> {
  return {
    from(table: string) {
      const reply = replies[table] ?? { data: [], error: null };
      const paging = newPagedQuery();
      const builder: Record<string, unknown> = {
        then: (resolve: (value: Reply) => unknown) =>
          Promise.resolve(
            reply.data === null ? reply : { ...reply, data: answerPage(reply.data, paging) },
          ).then(resolve),
      };
      for (const method of ["select", "or", "gte", "order", "limit", "gt"]) {
        builder[method] = (...args: unknown[]) => {
          trackPaging(paging, method, args);
          return builder;
        };
      }
      return builder;
    },
  } as unknown as SupabaseClient<Database>;
}

const OK: Reply = { data: [], error: null };
const FAILED: Reply = { data: null, error: { message: "boom" } };

describe("loadAnalytics", () => {
  it("empty reads are a real, empty report", async () => {
    const result = await loadAnalytics(client({}), 30);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.report.totals.open).toBe(0);
      expect(result.report.agents).toEqual([]);
    }
  });

  it.each(["tasks", "agents", "approvals", "atlas_decisions"])(
    "a failed %s read is a failure, not zeros",
    async (table) => {
      const result = await loadAnalytics(client({ tasks: OK, [table]: FAILED }), 30);
      expect(result).toEqual({ ok: false });
    },
  );

  it("counts every task past the 1000-row cap", async () => {
    const tasks = Array.from({ length: 1101 }, (_, index) => ({
      id: String(index + 1).padStart(6, "0"),
      assignee_id: null,
      status: index < 735 ? "todo" : "done",
      created_at: "2026-11-01T00:00:00Z",
      completed_at: index < 735 ? null : "2026-11-02T00:00:00Z",
      archived_at: null,
      deleted_at: null,
      is_ai_blocker: false,
    }));
    const result = await loadAnalytics(client({ tasks: { data: tasks, error: null } }), 30);
    expect(result.ok && result.report.totals).toMatchObject({ open: 735, done: 366 });
  });
});
