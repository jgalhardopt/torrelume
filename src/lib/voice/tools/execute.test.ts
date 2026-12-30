/** @vitest-environment node */
import { expect, it } from "vitest";

import { runRead, type ExecContext } from "./execute";

it("tells the call which words of the briefing are a colleague's, and when a next step is due", async () => {
  const task = (id: string, colleague: boolean) => ({
    id,
    title: id,
    status: "todo",
    priority: "urgent",
    project: null,
    deadline_at: null,
    colleague_text: colleague,
  });
  const step = (next_step: string, colleague: boolean) => ({
    next_step,
    due: "2026-12-28",
    colleague_text: colleague,
  });
  const body = {
    urgent_tasks: [task("hers", true), task("his", false)],
    seguimentos: { next_steps: [step("Pay", true), step("Call", false)] },
  };
  const ctx = {
    agent: { invoke: async () => ({ status: 200, body }) },
    now: new Date("2026-12-27T10:00:00Z"),
  } as unknown as ExecContext;
  const outcome = JSON.stringify(await runRead("resumo_do_dia", {} as never, ctx));
  expect(outcome.match(/written by a colleague/g)).toHaveLength(2);
  expect(outcome).toContain('"next_step":"Pay","due":"2026-12-28","colleague_text"');
  expect(outcome).toContain('"next_step":"Call","due":"2026-12-28"}');
});
