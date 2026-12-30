/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import { createSupabaseShareRepository } from "./supabase-repository";

/** Records the query and answers "nothing": what matters is what was asked. */
function recorder() {
  const calls: string[] = [];
  const query: unknown = new Proxy(() => undefined, {
    get(_target, name) {
      if (name === "then")
        return (done: (value: unknown) => void) => done({ data: null, error: null });
      return (...args: unknown[]) => {
        calls.push(`${String(name)}(${args.map((arg) => JSON.stringify(arg)).join(",")})`);
        return query;
      };
    },
  });
  return { calls, client: query as Parameters<typeof createSupabaseShareRepository>[0] };
}

describe("a guest's notes (ADR-0032 D5)", () => {
  it("are read without those filed under Money", async () => {
    const { calls, client } = recorder();
    await createSupabaseShareRepository(client).listProjectNotes("p", 10);
    expect(calls).toContain('eq("is_money",false)');
  });

  it("are not found by id either, so a filed one can be neither changed nor deleted", async () => {
    const { calls, client } = recorder();
    await createSupabaseShareRepository(client).getProjectNote("n");
    expect(calls).toContain('eq("is_money",false)');
  });
});
