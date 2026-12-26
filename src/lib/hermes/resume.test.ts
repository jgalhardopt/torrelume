import { afterEach, describe, expect, it, vi } from "vitest";

import type { PostKanbanResult } from "@/lib/hermes/client";

import type { CardHistory } from "./card";
import { approvalAnswer, resumeHermesAfterDecision, type ResumeDeps } from "./resume";

const QUESTION = "11111111-1111-4111-8111-111111111111";
const ORIGIN = "22222222-2222-4222-8222-222222222222";

type TaskRow = { external_ref: string | null; parent_task_id: string | null };
type Events = CardHistory["events"];

/** What a delegated task's events say: the bridge reported the card, the hand-off claimed the task. */
const delegated = (external_ref: string): Events => [
  { type: "update", actor: "admin", payload: { via: "delegate", delegated_to: "agent-dev" } },
  { type: "update", actor: "atlas", payload: { via: "agent-api", external_ref } },
];

/** Tasks count as delegated unless `events` says otherwise for one. */
function makeDeps(tasks: Record<string, TaskRow | null>, events: Record<string, Events> = {}) {
  const post = vi.fn(async (_payload: unknown): Promise<PostKanbanResult> => ({
    ok: true,
    status: 200,
  }));
  const deps: ResumeDeps = {
    getTask: async (id) => {
      const row = tasks[id];
      if (row === undefined || row === null) return null;
      return { id, assignee_id: null, ...row };
    },
    getCardHistory: async (id) => ({
      events: events[id] ?? delegated(tasks[id]?.external_ref ?? ""),
    }),
    post,
  };
  return { deps, post };
}

describe("approvalAnswer", () => {
  it("maps approved without text to the default", () => {
    expect(approvalAnswer("approved", undefined)).toBe("Aprovado.");
  });
  it("uses the answer when given", () => {
    expect(approvalAnswer("approved", "Sim, avança.")).toBe("Sim, avança.");
    expect(approvalAnswer("answered", "Faz assim.")).toBe("Faz assim.");
  });
  it("prefixes rejections", () => {
    expect(approvalAnswer("rejected", undefined)).toBe("Rejeitado.");
    expect(approvalAnswer("rejected", "fora de âmbito")).toBe("Rejeitado. fora de âmbito");
  });
});

describe("resumeHermesAfterDecision", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["https://torrelume.example.com/", "https://torrelume.example.com/api/webhooks/ingest"],
    ["", "http://localhost:3000/api/webhooks/ingest"],
  ])("calls back to this install only (NEXT_PUBLIC_SITE_URL=%j)", async (site, ingestUrl) => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", site);
    const { deps, post } = makeDeps({
      [QUESTION]: { external_ref: "t_abc", parent_task_id: null },
    });
    await resumeHermesAfterDecision({ approvalTaskId: QUESTION, decision: "approved" }, deps);
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ callback: { ingest_url: ingestUrl } }),
    );
  });

  it("resolves the question task's own external_ref and posts the unblock", async () => {
    const { deps, post } = makeDeps({
      [QUESTION]: { external_ref: "t_abc", parent_task_id: null },
    });

    const result = await resumeHermesAfterDecision(
      { approvalTaskId: QUESTION, decision: "approved" },
      deps,
    );

    expect(result).toEqual({ resumed: true });
    expect(post).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "unblock",
        task_id: QUESTION,
        external_ref: "t_abc",
        answer_md: "Aprovado.",
      }),
    );
  });

  it("falls back to the origin task's external_ref via parent_task_id", async () => {
    const { deps, post } = makeDeps({
      [QUESTION]: { external_ref: null, parent_task_id: ORIGIN },
      [ORIGIN]: { external_ref: "t_66494c52", parent_task_id: null },
    });

    const result = await resumeHermesAfterDecision(
      { approvalTaskId: QUESTION, decision: "answered", answer: "Avança sem gap." },
      deps,
    );

    expect(result).toEqual({ resumed: true });
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "unblock",
        task_id: ORIGIN,
        external_ref: "t_66494c52",
        answer_md: "Avança sem gap.",
      }),
    );
  });

  it("uses the blocked task's card, never one written on the question next to it", async () => {
    const { deps, post } = makeDeps({
      [QUESTION]: { external_ref: "t_other", parent_task_id: ORIGIN },
      [ORIGIN]: { external_ref: "t_own", parent_task_id: null },
    });
    await resumeHermesAfterDecision({ approvalTaskId: QUESTION, decision: "approved" }, deps);
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ task_id: ORIGIN, external_ref: "t_own" }),
    );
  });

  it("sends nothing for a card the asking key wrote on its own task", async () => {
    const { deps, post } = makeDeps(
      {
        [QUESTION]: { external_ref: null, parent_task_id: ORIGIN },
        [ORIGIN]: { external_ref: "t_somebody_elses", parent_task_id: null },
      },
      {
        [ORIGIN]: [
          {
            type: "created",
            actor: "n8n",
            payload: { via: "ingest", external_ref: "t_somebody_elses" },
          },
        ],
      },
    );
    expect(
      await resumeHermesAfterDecision({ approvalTaskId: QUESTION, decision: "approved" }, deps),
    ).toEqual({ resumed: false, skipped: "untrusted_ref" });
    expect(post).not.toHaveBeenCalled();
  });

  it("resumes nothing, and does not throw, when the history cannot be read", async () => {
    const { deps, post } = makeDeps({ [QUESTION]: { external_ref: "t_1", parent_task_id: null } });
    deps.getCardHistory = async () => {
      throw new Error("card history: timeout");
    };
    expect(
      await resumeHermesAfterDecision({ approvalTaskId: QUESTION, decision: "approved" }, deps),
    ).toEqual({ resumed: false });
    expect(post).not.toHaveBeenCalled();
  });

  it("skips when the question task is gone", async () => {
    const { deps, post } = makeDeps({ [QUESTION]: null });

    const result = await resumeHermesAfterDecision(
      { approvalTaskId: QUESTION, decision: "approved" },
      deps,
    );

    expect(result).toEqual({ resumed: false, skipped: "no_task" });
    expect(post).not.toHaveBeenCalled();
  });

  it("skips when no external_ref resolves", async () => {
    const { deps, post } = makeDeps({
      [QUESTION]: { external_ref: null, parent_task_id: null },
    });

    const result = await resumeHermesAfterDecision(
      { approvalTaskId: QUESTION, decision: "approved" },
      deps,
    );

    expect(result).toEqual({ resumed: false, skipped: "no_ref" });
    expect(post).not.toHaveBeenCalled();
  });

  it("reports a failed hand-off without throwing", async () => {
    const { deps, post } = makeDeps({
      [QUESTION]: { external_ref: "t_abc", parent_task_id: null },
    });
    post.mockResolvedValue({
      ok: false,
      code: "http_error",
      status: 502,
      error: "hermes: HTTP 502",
    });

    const result = await resumeHermesAfterDecision(
      { approvalTaskId: QUESTION, decision: "rejected" },
      deps,
    );

    expect(result).toEqual({ resumed: false });
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ answer_md: "Rejeitado." }));
  });
});
