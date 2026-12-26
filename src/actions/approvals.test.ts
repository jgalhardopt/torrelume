import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const createServiceClient = vi.fn();
const revalidatePath = vi.fn();
const postKanbanAction = vi.fn(async () => ({ ok: true as const, status: 200 }));
const log = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/hermes/client", () => ({ postKanbanAction }));
vi.mock("@/lib/log", () => ({ log }));
const loadCardHistory = vi.fn();
vi.mock("@/lib/hermes/card", async (original) => ({
  ...(await original<typeof import("@/lib/hermes/card")>()),
  loadCardHistory,
}));

const { decideTaskApproval, listOpenApprovals, listTaskApprovals } = await import("./approvals");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const APPROVAL = "11111111-1111-4111-8111-111111111111";
const TASK = "22222222-2222-4222-8222-222222222222";
const ORIGIN = "44444444-4444-4444-8444-444444444444";
const PROJECT = "33333333-3333-4333-8333-333333333333";

type Result = { data: unknown; error: { code?: string; message: string } | null };
type RpcCall = { name: string; args: Record<string, unknown> };

/**
 * A queue-driven `supabase.from(...)` stand-in: each awaited chain consumes the next
 * result, so the three reads of `listOpenApprovals` can be scripted in order.
 */
function mockSupabase(queue: Result[]) {
  const calls: Array<{ table: string; op: string; values?: unknown }> = [];

  const from = vi.fn((table: string) => {
    const builder: Record<string, unknown> = {
      insert: (values: unknown) => {
        calls.push({ table, op: "insert", values });
        return builder;
      },
      update: (values: unknown) => {
        calls.push({ table, op: "update", values });
        return builder;
      },
      select: () => builder,
      eq: () => builder,
      in: () => builder,
      is: () => builder,
      order: () => builder,
      limit: () => builder,
      maybeSingle: () => Promise.resolve(queue.shift() ?? { data: null, error: null }),
      single: () => Promise.resolve(queue.shift() ?? { data: null, error: null }),
      then: (resolve: (value: Result) => unknown) =>
        Promise.resolve(queue.shift() ?? { data: null, error: null }).then(resolve),
    };
    return builder;
  });

  createClient.mockResolvedValue({ from });
  return { calls, from };
}

/**
 * `decideTaskApproval` reads through `from(...)` and writes through the
 * `decide_approval` RPC on the service client; the queue interleaves the two.
 */
function mockDecisionClient(queue: Result[]) {
  const rpcCalls: RpcCall[] = [];
  const from = vi.fn(() => ({
    select: () => ({
      eq: () => ({
        maybeSingle: () => Promise.resolve(queue.shift() ?? { data: null, error: null }),
      }),
    }),
  }));
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    rpcCalls.push({ name, args });
    return queue.shift() ?? { data: null, error: null };
  });

  createServiceClient.mockReturnValue({ from, rpc });
  return { rpcCalls };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

describe("listOpenApprovals", () => {
  it("joins pending approvals with their task and project", async () => {
    mockSupabase([
      {
        data: [
          {
            id: APPROVAL,
            task_id: TASK,
            question: "Publico o site?",
            options: ["approve", "reject"],
            created_at: "2026-09-18T09:00:00.000Z",
          },
        ],
        error: null,
      },
      {
        data: [
          {
            id: TASK,
            title: "Publicar o site",
            description_md: "O certificado está pronto.",
            project_id: PROJECT,
            priority: "high",
            deadline_at: null,
          },
        ],
        error: null,
      },
      { data: [{ id: PROJECT, name: "Obra" }], error: null },
    ]);

    const result = await listOpenApprovals();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.approvals).toEqual([
      {
        id: APPROVAL,
        task_id: TASK,
        question: "Publico o site?",
        options: ["approve", "reject"],
        created_at: "2026-09-18T09:00:00.000Z",
        context_md: "O certificado está pronto.",
        task_title: "Publicar o site",
        task_priority: "high",
        task_deadline_at: null,
        project_id: PROJECT,
        project_name: "Obra",
      },
    ]);
  });

  it("refuses an unauthenticated caller without touching the database", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await listOpenApprovals();

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("decideTaskApproval", () => {
  it("decides through the atomic RPC and revalidates", async () => {
    const { rpcCalls } = mockDecisionClient([
      { data: { id: APPROVAL, task_id: TASK, decision: "pending" }, error: null },
      {
        data: { decided: true, task_id: TASK, approval_id: APPROVAL, decision: "approved" },
        error: null,
      },
    ]);

    await expect(
      decideTaskApproval({ approvalId: APPROVAL, decision: "approved" }),
    ).resolves.toEqual({ ok: true });

    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]?.name).toBe("decide_approval");
    expect(rpcCalls[0]?.args).toMatchObject({
      p_approval_id: APPROVAL,
      p_decision: "approved",
      p_answer_md: null,
      p_decided_via: "web",
      p_actor: "admin",
      p_payload: { via: "ui", decision: "approved", has_answer: false },
    });

    expect(revalidatePath).toHaveBeenCalledWith("/approvals");
    expect(revalidatePath).toHaveBeenCalledWith("/");
    // no Hermes ref on the approval's task → no resume POST
    expect(postKanbanAction).not.toHaveBeenCalled();
  });

  it("resumes the blocked Hermes card after the decision", async () => {
    mockDecisionClient([
      { data: { id: APPROVAL, task_id: TASK, decision: "pending" }, error: null },
      {
        data: { decided: true, task_id: TASK, approval_id: APPROVAL, decision: "approved" },
        error: null,
      },
      // resume reads: the question task links the blocked origin task as parent
      { data: { id: TASK, external_ref: null, parent_task_id: ORIGIN }, error: null },
      {
        data: { id: ORIGIN, external_ref: "t_66494c52", parent_task_id: null, assignee_id: null },
        error: null,
      },
    ]);
    // The owner delegated the task and the bridge reported its card.
    loadCardHistory.mockResolvedValue({
      events: [
        { type: "update", actor: "admin", payload: { via: "delegate", delegated_to: "a-dev" } },
        {
          type: "update",
          actor: "atlas",
          payload: { via: "agent-api", external_ref: "t_66494c52" },
        },
      ],
    });

    await expect(
      decideTaskApproval({
        approvalId: APPROVAL,
        decision: "approved",
        answer_md: "Avança sem gap.",
      }),
    ).resolves.toEqual({ ok: true });

    expect(loadCardHistory).toHaveBeenCalledWith(expect.anything(), ORIGIN);
    expect(postKanbanAction).toHaveBeenCalledOnce();
    expect(postKanbanAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "unblock",
        task_id: ORIGIN,
        external_ref: "t_66494c52",
        answer_md: "Avança sem gap.",
      }),
    );
  });

  it("409s an approval that was already decided", async () => {
    const { rpcCalls } = mockDecisionClient([
      { data: { id: APPROVAL, task_id: TASK, decision: "approved" }, error: null },
    ]);

    const result = await decideTaskApproval({ approvalId: APPROVAL, decision: "rejected" });

    expect(result).toEqual({
      ok: false,
      error: { code: "conflict", message: "Esta aprovação já foi decidida." },
    });
    expect(rpcCalls).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("409s when a concurrent decide wins the compare-and-set inside the RPC", async () => {
    mockDecisionClient([
      { data: { id: APPROVAL, task_id: TASK, decision: "pending" }, error: null },
      { data: { decided: false }, error: null },
    ]);

    const result = await decideTaskApproval({ approvalId: APPROVAL, decision: "approved" });

    expect(result).toMatchObject({ ok: false, error: { code: "conflict" } });
  });

  it("refuses a bare approval of a request with options of its own, and takes the option", async () => {
    const pending = {
      data: { id: APPROVAL, task_id: TASK, decision: "pending", options: ["Calma", "Viva"] },
      error: null,
    };
    const bare = mockDecisionClient([pending]);
    await expect(
      decideTaskApproval({ approvalId: APPROVAL, decision: "approved" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(bare.rpcCalls).toHaveLength(0);

    const chosen = mockDecisionClient([pending, { data: { decided: true }, error: null }]);
    await expect(
      decideTaskApproval({ approvalId: APPROVAL, decision: "answered", answer_md: "Calma" }),
    ).resolves.toEqual({ ok: true });
    expect(chosen.rpcCalls[0]?.args).toMatchObject({
      p_decision: "answered",
      p_answer_md: "Calma",
    });
  });

  it("requires an answer for the 'answered' decision", async () => {
    const result = await decideTaskApproval({ approvalId: APPROVAL, decision: "answered" });

    expect(result).toEqual({
      ok: false,
      error: { code: "validation_failed", message: "Escreve a resposta." },
    });
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await decideTaskApproval({ approvalId: APPROVAL, decision: "approved" });

    expect(result).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});

describe("listTaskApprovals", () => {
  it("lists the pending requests of a task and of the questions under it", async () => {
    const row = {
      id: APPROVAL,
      task_id: TASK,
      question: "Que voz?",
      options: ["Calma", 3, "Viva"],
      created_at: "2026-09-18T09:00:00.000Z",
    };
    const { from } = mockSupabase([
      { data: [{ id: TASK }], error: null },
      { data: [row], error: null },
    ]);

    await expect(listTaskApprovals(ORIGIN)).resolves.toEqual({
      ok: true,
      approvals: [{ ...row, options: ["Calma", "Viva"] }],
    });
    expect(from.mock.calls.map(([table]) => table)).toEqual(["tasks", "approvals"]);
  });

  it("refuses an unauthenticated caller without touching the database", async () => {
    getAdminUser.mockResolvedValue(null);
    await expect(listTaskApprovals(TASK)).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
    expect(createClient).not.toHaveBeenCalled();
  });
});
