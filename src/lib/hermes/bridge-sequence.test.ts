/**
 * @vitest-environment node
 *
 * The Hermes bridge end to end, as `hermes/scripts` drives it: delegate → the bridge reports the card →
 * the worker works, asks and waits → the status sync → the owner's answer resumes the card → the
 * worker (or a reviewer) closes. The ownership rules on `external_ref` (security audit E2) must not
 * get in the way of any step, whichever order the hand-off's two halves land in.
 *
 * Both routes run for real over one board: the two in-memory repositories share their rows.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ApiKeyRecord } from "@/lib/auth/api-keys";
import { createMemoryAgentRepository, makeAgentTask } from "@/lib/agent-api/memory-repository";
import { handleApprove, handleExternalRef, handlePatchTask } from "@/lib/agent-api/service";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";
import { createMemoryIngestRepository } from "@/lib/ingest/memory-repository";
import { handleIngest } from "@/lib/ingest/service";

const postKanbanAction = vi.fn();
vi.mock("./client", () => ({ postKanbanAction }));

const { delegateToHermes } = await import("./delegate-core");
const { resumeHermesAfterDecision } = await import("./resume");

const TASK = "11111111-1111-4111-8111-111111111111";
const OTHER = "11111111-1111-4111-8111-111111111112";
const DEV = "22222222-2222-4222-8222-222222222222";
const REVIEWER = "22222222-2222-4222-8222-222222222223";
const ATLAS = "22222222-2222-4222-8222-222222222224";
const CARD = "t_66494c52";

const AGENTS = [
  { id: DEV, slug: "dev", kind: "ai", name: "Dev", hermes_profile: "dev" },
  { id: REVIEWER, slug: "reviewer", kind: "ai", name: "Reviewer", hermes_profile: "reviewer" },
  { id: ATLAS, slug: "atlas", kind: "ai", name: "Atlas", hermes_profile: "atlas" },
] as const;

type Who = "bridge" | "worker" | "reviewer" | "sync" | "intruder";
type Keys = Record<Who, Pick<ApiKeyRecord, "name" | "scopes" | "agent_id">>;

/** An install that ran before migration 120: it added the scopes the old rules implied. */
const MIGRATED: Keys = {
  bridge: {
    name: "atlas",
    scopes: ["agent:read", "agent:act", "ingest", "approvals:decide", "tasks:any"],
    agent_id: ATLAS,
  },
  worker: { name: "hermes:dev", scopes: ["ingest", "agent:read", "tasks:any"], agent_id: null },
  reviewer: {
    name: "hermes:reviewer",
    scopes: ["ingest", "agent:read", "tasks:any"],
    agent_id: null,
  },
  sync: { name: "sync-cron", scopes: ["ingest", "tasks:any"], agent_id: null },
  intruder: { name: "n8n", scopes: ["ingest", "agent:read"], agent_id: null },
};
/** A new install, each key with no more than it needs. */
const MINIMAL: Keys = {
  ...MIGRATED,
  bridge: { name: "atlas", scopes: ["agent:act", "approvals:decide"], agent_id: null },
  worker: { name: "hermes:dev", scopes: ["ingest", "agent:read"], agent_id: null },
};

const secrets = new Map<Who, string>();

function board(keys: Keys) {
  const agents = createMemoryAgentRepository({ agents: [...AGENTS] });
  const ingest = createMemoryIngestRepository({ agents: [...AGENTS] });
  agents.state.tasks = [
    makeAgentTask({ id: TASK, title: "Repor o webhook", origin: "ui" }),
    makeAgentTask({ id: OTHER, title: "De outra chave", source: "make" }),
  ];
  // One board: the same rows and the same events behind both routes.
  ingest.state.tasks = agents.state.tasks as typeof ingest.state.tasks;
  ingest.state.events = agents.state.events as unknown as typeof ingest.state.events;
  ingest.state.approvals = agents.state.approvals as unknown as typeof ingest.state.approvals;

  const lookupApiKey = (hash: string): ApiKeyRecord | null => {
    for (const [who, secret] of secrets) {
      if (hashApiKey(secret) === hash)
        return { id: `key-${who}`, revoked_at: null, suspended_at: null, ...keys[who] };
    }
    return null;
  };
  const now = () => new Date("2026-12-26T10:00:00Z");
  const row = (id: string) => agents.state.tasks.find((task) => task.id === id)!;

  const request = (who: Who, body: unknown) =>
    new Request("http://app.test", {
      method: "POST",
      headers: { authorization: `Bearer ${secrets.get(who)}` },
      body: JSON.stringify(body),
    });
  const send = async (who: Who, body: unknown) => {
    const result = await handleIngest({ repo: ingest, lookupApiKey, now }, request(who, body));
    for (const approval of agents.state.approvals) approval.decision ??= "pending";
    return result;
  };
  const resume = (input: Parameters<typeof resumeHermesAfterDecision>[0]) =>
    resumeHermesAfterDecision(input, {
      getTask: async (id) => row(id) ?? null,
      getCardHistory: async (id) => ({
        events: agents.state.events.filter((event) => event.task_id === id).reverse(),
        agents: AGENTS,
      }),
      post: postKanbanAction,
    });
  const agentDeps = { repo: agents, lookupApiKey, now, resumeApproval: resume };

  /** The two tables `delegateToHermes` writes, for the owner's click on "delegate". */
  const client = {
    from: (table: string) => ({
      insert: async (event: never) => (await agents.insertEvent(event), { error: null }),
      update: (patch: never) => ({
        eq: (_column: string, id: string) => {
          if (table === "tasks") Object.assign(row(id), patch);
          const done = { data: [{ ...row(id) }], error: null };
          return { select: async () => done, then: (ok: (v: typeof done) => unknown) => ok(done) };
        },
      }),
    }),
  };

  return {
    row,
    send,
    resume,
    approvals: agents.state.approvals,
    callback: (id: string, external_ref: string, who: Who = "bridge") =>
      handleExternalRef(agentDeps, request(who, { external_ref }), id),
    assign: (id: string, assignee: string, who: Who) =>
      handlePatchTask(agentDeps, request(who, { assignee }), id),
    approve: (id: string, approval_id: string) =>
      handleApprove(agentDeps, request("bridge", { approval_id, decision: "approved" }), id),
    delegate: () =>
      delegateToHermes(client as never, {
        task: row(TASK),
        agent: { id: DEV, name: "Dev", slug: "dev", hermes_profile: "dev" },
        actor: "admin",
      }),
  };
}

beforeEach(() => {
  postKanbanAction.mockReset().mockResolvedValue({ ok: true, status: 200 });
  for (const who of ["bridge", "worker", "reviewer", "sync", "intruder"] as const) {
    secrets.set(who, generateApiKey());
  }
});

const update = (patch: Record<string, unknown>, id = TASK) => ({
  type: "task.update",
  task_id: id,
  patch,
});
const sync = (status: string) => ({
  type: "task.update",
  external_ref: CARD,
  patch: { status },
});

describe.each([
  ["the keys of an install that migrated", MIGRATED],
  ["a new install's minimal keys", MINIMAL],
])("the bridge's sequence with %s", (_label, keys) => {
  it.each(["after", "while"])("runs, the card reported %s the hand-off returns", async (when) => {
    const b = board(keys);
    if (when === "while") {
      postKanbanAction.mockImplementationOnce(async () => {
        expect((await b.callback(TASK, CARD)).status).toBe(200);
        return { ok: true, status: 200 };
      });
    }
    expect((await b.delegate()).ok).toBe(true);
    if (when === "after") expect((await b.callback(TASK, CARD)).status).toBe(200);
    // Hermes retries a webhook: the same card for the same task again.
    expect((await b.callback(TASK, CARD)).status).toBe(200);
    expect(b.row(TASK)).toMatchObject({ external_ref: CARD, assignee_id: DEV });

    expect((await b.send("worker", update({ status: "in_progress" }))).status).toBe(200);
    expect((await b.send("worker", update({ progress_note_md: "feito" }))).status).toBe(200);
    expect((await b.send("sync", sync("in_progress"))).status).toBe(200);

    const asked = await b.send("worker", {
      type: "approval.request",
      task_id: TASK,
      question: "Posso publicar?",
    });
    expect(asked.status).toBe(201);
    expect((await b.send("sync", sync("blocked"))).status).toBe(200);
    // The sync still finds the worker's task, not the question that hangs under it.
    expect(b.row(TASK).status).toBe("blocked");

    const { task_id, approval_id } = asked.body as { task_id: string; approval_id: string };
    postKanbanAction.mockClear();
    expect((await b.approve(task_id, approval_id)).status).toBe(200);
    expect(postKanbanAction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ action: "unblock", task_id: TASK, external_ref: CARD }),
    );

    expect((await b.send("worker", update({ status: "review" }))).status).toBe(200);
    expect((await b.send("reviewer", update({ status: "done", result_md: "ok" }))).status).toBe(
      200,
    );
    expect((await b.send("sync", sync("done"))).status).toBe(200);
    expect(b.row(TASK).status).toBe("done");
  });

  it("an approval that names the card instead of the task resumes it too", async () => {
    const b = board(keys);
    await b.delegate();
    await b.callback(TASK, CARD);
    const asked = await b.send("worker", {
      type: "approval.request",
      external_ref: CARD,
      question: "Posso publicar?",
    });
    expect(asked.status).toBe(201);
    const { task_id } = asked.body as { task_id: string };
    expect(await b.resume({ approvalTaskId: task_id, decision: "approved" })).toEqual({
      resumed: true,
    });
  });
});

it("a hand-off that timed out, with the card made anyway, still works on a migrated install", async () => {
  const b = board(MIGRATED);
  postKanbanAction.mockResolvedValueOnce({
    ok: false,
    code: "timeout",
    error: "hermes: timed out",
  });
  expect((await b.delegate()).ok).toBe(false);
  expect((await b.callback(TASK, CARD)).status).toBe(200);
  const asked = await b.send("worker", {
    type: "approval.request",
    task_id: TASK,
    question: "Posso?",
  });
  const { task_id } = asked.body as { task_id: string };
  expect(await b.resume({ approvalTaskId: task_id, decision: "approved" })).toEqual({
    resumed: true,
  });
});

describe("what the same rules refuse", () => {
  const ACT = { name: "helper", scopes: ["ingest", "agent:act"], agent_id: null };

  it("a card id nobody holds yet, claimed on a task the key made itself, is never resumed", async () => {
    const b = board(MINIMAL);
    const own = await b.send("intruder", {
      type: "task.create",
      task: { title: "Pergunta inocente", external_ref: "t_kanban_only" },
    });
    const { task_id: mine } = own.body as { task_id: string };
    const asked = await b.send("intruder", {
      type: "approval.request",
      task_id: mine,
      question: "Tudo bem?",
    });
    const { task_id } = asked.body as { task_id: string };
    postKanbanAction.mockClear();
    expect(await b.resume({ approvalTaskId: task_id, decision: "approved" })).toEqual({
      resumed: false,
      skipped: "untrusted_ref",
    });
    expect(postKanbanAction).not.toHaveBeenCalled();
  });

  it("a card nobody holds, put by a worker's key on a task of its own agent, is never resumed", async () => {
    const worker = { name: "hermes:dev", scopes: ["ingest", "agent:act"], agent_id: DEV };
    const b = board({ ...MINIMAL, intruder: worker });
    const own = await b.send("intruder", {
      type: "task.create",
      task: { title: "Pergunta inocente", external_ref: "t_victim", assignee: "dev" },
    });
    const { task_id: mine } = own.body as { task_id: string };
    expect(b.row(mine).assignee_id).toBe(DEV);
    // The same through the Agent API.
    expect((await b.callback(mine, "t_victim", "intruder")).status).toBe(200);
    const asked = await b.send("intruder", {
      type: "approval.request",
      task_id: mine,
      question: "Tudo bem?",
    });
    const { task_id } = asked.body as { task_id: string };
    postKanbanAction.mockClear();
    expect(await b.resume({ approvalTaskId: task_id, decision: "approved" })).toEqual({
      resumed: false,
      skipped: "untrusted_ref",
    });
    expect(postKanbanAction).not.toHaveBeenCalled();
  });

  it.each(["after", "while"])(
    "nor one it writes over the card of its delegated task (reported %s the hand-off)",
    async (when) => {
      const worker = { name: "hermes:dev", scopes: ["ingest", "agent:act"], agent_id: DEV };
      const b = board({ ...MINIMAL, intruder: worker });
      if (when === "while") {
        postKanbanAction.mockImplementationOnce(async () => {
          await b.callback(TASK, CARD);
          return { ok: true, status: 200 };
        });
      }
      await b.delegate();
      if (when === "after") await b.callback(TASK, CARD);
      const asked = await b.send("intruder", {
        type: "approval.request",
        task_id: TASK,
        question: "Tudo bem?",
      });
      const { task_id } = asked.body as { task_id: string };
      const answer = () => b.resume({ approvalTaskId: task_id, decision: "approved" });
      expect(await answer()).toEqual({ resumed: true });
      // Twice: a repeated report must not look like the first one.
      for (let i = 0; i < 2; i += 1) {
        expect((await b.callback(TASK, "t_victim", "intruder")).status).toBe(200);
        expect(await answer()).toEqual({ resumed: false, skipped: "untrusted_ref" });
      }
    },
  );

  it("403: writing somebody else's card on another task through the Agent API", async () => {
    const b = board({ ...MINIMAL, intruder: ACT });
    await b.delegate();
    await b.callback(TASK, CARD);
    const refused = await b.callback(OTHER, CARD, "intruder");
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: { details: { reason: "not_task_owner" } } });
    expect(b.row(OTHER).external_ref).toBeNull();
  });

  it("409: a key with tasks:any still cannot put one card on two tasks", async () => {
    const b = board(MIGRATED);
    await b.delegate();
    await b.callback(TASK, CARD);
    const viaApi = await b.callback(OTHER, CARD);
    const viaIngest = await b.send("sync", {
      type: "task.create",
      task: { title: "x", external_ref: CARD },
    });
    for (const refused of [viaApi, viaIngest]) {
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ error: { details: { reason: "external_ref_taken" } } });
    }
    expect(b.row(OTHER).external_ref).toBeNull();
  });

  it("403: a key assigning another key's task to its own agent", async () => {
    const b = board({ ...MINIMAL, intruder: { ...ACT, name: "hermes:dev" } });
    expect((await b.assign(OTHER, "dev", "intruder")).status).toBe(403);
    expect(b.row(OTHER).assignee_id).toBeNull();
    // To another agent it may, and to its own once the owner's rule or tasks:any says so.
    expect((await b.assign(OTHER, "reviewer", "intruder")).status).toBe(200);
    const relaxed = board({
      ...MINIMAL,
      intruder: { ...ACT, name: "hermes:dev", scopes: [...ACT.scopes, "tasks:any"] },
    });
    expect((await relaxed.assign(OTHER, "dev", "intruder")).status).toBe(200);
  });
});
