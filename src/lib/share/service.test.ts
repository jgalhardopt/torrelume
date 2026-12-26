/**
 * @vitest-environment node
 *
 * The guest share service against the in-memory repository.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { shareViewSchema } from "@/lib/contracts";
import { hashShareToken } from "@/lib/crypto/hash";
import { generateShareToken } from "@/lib/crypto/tokens";
import { createRateLimiter } from "@/lib/ratelimit";

import {
  createMemoryShareRepository,
  makeShareLink,
  makeShareTask,
  type MemoryShareRepository,
} from "./memory-repository";
import type { ShareLink } from "./repository";
import {
  addShareNote,
  completeShareTask,
  GUEST_COMPLETED_EVENT,
  GUEST_NOTE_EVENT,
  handleShareComplete,
  handleShareNote,
  handleShareView,
  requestContext,
  resolveShare,
  resolveShareForPage,
  SHARE_RATE_LIMITS,
  type ShareDeps,
} from "./service";

const PEPPER = "test-pepper";
const NOW = new Date("2026-09-16T10:00:00.000Z");
const PROJECT = "11111111-1111-4111-8111-111111111111";

const TOKEN = generateShareToken();
const TOKEN_HASH = hashShareToken(TOKEN, PEPPER);

function ctx(token = TOKEN, ip = "203.0.113.7") {
  return { ip, token };
}

function build(
  link: ShareLink,
  tasks = [
    makeShareTask({ project_id: PROJECT, title: "Medir a sala", priority: "high" }),
    makeShareTask({ project_id: PROJECT, title: "Enviar fotos", priority: "urgent" }),
    makeShareTask({ project_id: PROJECT, title: "Feito", status: "done" }),
  ],
): { deps: ShareDeps; repo: MemoryShareRepository } {
  const repo = createMemoryShareRepository({
    links: [{ link, token_hash: TOKEN_HASH }],
    tasks,
    projects: [{ id: PROJECT, name: "Nettlebrook Bakery" }],
  });
  return {
    repo,
    deps: {
      repo,
      pepper: PEPPER,
      now: () => NOW,
      limiter: createRateLimiter(),
    },
  };
}

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
    return 200;
  } catch (error) {
    return (error as { status: number }).status;
  }
}

/* -------------------------------------------------------------------------- */

describe("resolveShare", () => {
  let link: ShareLink;

  beforeEach(() => {
    link = makeShareLink({ scope: "project", project_id: PROJECT, label: "Obra" });
  });

  it("returns the sanitised guest view for a valid token", async () => {
    const { deps } = build(link);
    const { view } = await resolveShare(deps, ctx());

    expect(shareViewSchema.safeParse(view).success).toBe(true);
    expect(view.label).toBe("Obra");
    expect(view.project_name).toBe("Nettlebrook Bakery");
    expect(view.can_complete).toBe(true);
  });

  it("sorts by absolute urgency and hides closed tasks on a project link", async () => {
    const { deps } = build(link);
    const { view } = await resolveShare(deps, ctx());

    expect(view.tasks.map((task) => task.title)).toEqual(["Enviar fotos", "Medir a sala"]);
  });

  it("leaks no internal field beyond the six in the contract", async () => {
    const { deps } = build(link);
    const { view } = await resolveShare(deps, ctx());

    for (const task of view.tasks) {
      expect(Object.keys(task).sort()).toEqual([
        "deadline_at",
        "description_md",
        "id",
        "priority",
        "status",
        "title",
      ]);
    }
  });

  it("returns exactly the listed ids for a task_list link, whatever their status", async () => {
    const tasks = [
      makeShareTask({ title: "A" }),
      makeShareTask({ title: "B", status: "done" }),
      makeShareTask({ title: "C" }),
    ];
    const listed = [tasks[0]!.id, tasks[1]!.id];
    const { deps } = build(
      makeShareLink({ scope: "task_list", project_id: null, task_ids: listed }),
      tasks,
    );

    const { view } = await resolveShare(deps, ctx());
    expect(view.tasks.map((task) => task.title).sort()).toEqual(["A", "B"]);
    expect(view.project_name).toBeNull();
  });

  it("404s on an unknown token", async () => {
    const { deps } = build(link);
    expect(await statusOf(resolveShare(deps, ctx(generateShareToken())))).toBe(404);
  });

  it("404s on a malformed token without touching the database", async () => {
    const { deps, repo } = build(link);
    expect(await statusOf(resolveShare(deps, ctx("not a token!!")))).toBe(404);
    expect(repo.state.links[0]?.uses).toBe(0);
  });

  it("410s on a revoked link", async () => {
    const { deps } = build(
      makeShareLink({ project_id: PROJECT, revoked_at: "2026-09-01T00:00:00.000Z" }),
    );
    expect(await statusOf(resolveShare(deps, ctx()))).toBe(410);
  });

  it("410s on an expired link", async () => {
    const { deps } = build(
      makeShareLink({ project_id: PROJECT, expires_at: "2026-09-15T00:00:00.000Z" }),
    );
    expect(await statusOf(resolveShare(deps, ctx()))).toBe(410);
  });

  it("still resolves a link whose expiry is in the future", async () => {
    const { deps } = build(
      makeShareLink({ project_id: PROJECT, expires_at: "2026-10-01T00:00:00.000Z" }),
    );
    expect(await statusOf(resolveShare(deps, ctx()))).toBe(200);
  });

  it("500s when the pepper is not configured — never a bypass", async () => {
    const { deps } = build(link);
    expect(await statusOf(resolveShare({ ...deps, pepper: undefined }, ctx()))).toBe(500);
  });
});

/* -------------------------------------------------------------------------- */

describe("completeShareTask", () => {
  let link: ShareLink;

  beforeEach(() => {
    link = makeShareLink({ scope: "project", project_id: PROJECT });
  });

  it("sets the task done and writes guest.completed with actor guest:<link id>", async () => {
    const task = makeShareTask({ project_id: PROJECT });
    const { deps, repo } = build(link, [task]);

    const result = await completeShareTask(deps, ctx(), task.id, { done: true });

    expect(result).toEqual({ status: "done" });
    expect(repo.state.tasks[0]?.completed_at).toBe(NOW.toISOString());
    expect(repo.state.events).toHaveLength(1);
    expect(repo.state.events[0]?.type).toBe(GUEST_COMPLETED_EVENT);
    expect(repo.state.events[0]?.actor).toBe(`guest:${link.id}`);
    expect(repo.state.links[0]?.uses).toBe(1);
  });

  it("can undo its own tick with done: false", async () => {
    const task = makeShareTask({ project_id: PROJECT });
    const { deps, repo } = build(link, [task]);

    await completeShareTask(deps, ctx(), task.id, { done: true });
    expect(await completeShareTask(deps, ctx(), task.id, { done: false })).toEqual({
      status: "todo",
    });
    expect(repo.state.tasks[0]?.completed_at).toBeNull();
  });

  // A guest who kept an id could move any task of the project back to "todo".
  it.each([
    ["done", { status: "done" }],
    ["cancelled", { status: "cancelled" }],
    ["archived", { status: "done", archived_at: "2026-09-10T00:00:00.000Z" }],
  ] as const)("404s for a %s task the list does not show", async (_name, overrides) => {
    const task = makeShareTask({ project_id: PROJECT, ...overrides });
    const { deps, repo } = build(link, [task]);

    for (const done of [true, false]) {
      expect(await statusOf(completeShareTask(deps, ctx(), task.id, { done }))).toBe(404);
    }
    expect(await statusOf(addShareNote(deps, ctx(), task.id, { note: "olá" }))).toBe(404);
    expect(repo.state.tasks[0]?.status).toBe(overrides.status);
    expect(repo.state.events).toHaveLength(0);
  });

  it("does not turn a blocked task into todo", async () => {
    const task = makeShareTask({ project_id: PROJECT, status: "blocked" });
    const { deps, repo } = build(link, [task]);
    expect(await statusOf(completeShareTask(deps, ctx(), task.id, { done: false }))).toBe(403);
    expect(repo.state.tasks[0]?.status).toBe("blocked");
  });

  it("does not reopen a task the owner closed again after the guest's tick", async () => {
    const task = makeShareTask({ project_id: PROJECT });
    const { deps, repo } = build(link, [task]);
    await completeShareTask(deps, ctx(), task.id, { done: true });
    // The owner reopens and closes it: the status trigger writes a row for each change.
    for (const to of ["todo", "done"]) {
      await repo.insertEvent({ task_id: task.id, type: "status", actor: "admin", payload: { to } });
    }
    expect(await statusOf(completeShareTask(deps, ctx(), task.id, { done: false }))).toBe(404);
  });

  it("refuses to complete a cancelled task, or reopen a finished one, on a task list", async () => {
    const cancelled = makeShareTask({ status: "cancelled" });
    const finished = makeShareTask({ status: "done" });
    const list = makeShareLink({
      scope: "task_list",
      project_id: null,
      task_ids: [cancelled.id, finished.id],
    });
    const { deps, repo } = build(list, [cancelled, finished]);
    expect(await statusOf(completeShareTask(deps, ctx(), cancelled.id, { done: true }))).toBe(403);
    expect(await statusOf(completeShareTask(deps, ctx(), finished.id, { done: false }))).toBe(403);
    expect(repo.state.tasks.map((task) => task.status)).toEqual(["cancelled", "done"]);
  });

  it("carries an optional note into the event payload", async () => {
    const task = makeShareTask({ project_id: PROJECT });
    const { deps, repo } = build(link, [task]);

    await completeShareTask(deps, ctx(), task.id, { done: true, note: "entregue à porta" });
    expect(repo.state.events[0]?.payload).toMatchObject({ note: "entregue à porta" });
  });

  it("is idempotent: a repeat writes no second event", async () => {
    const task = makeShareTask({ project_id: PROJECT });
    const { deps, repo } = build(link, [task]);

    await completeShareTask(deps, ctx(), task.id, { done: true });
    const again = await completeShareTask(deps, ctx(), task.id, { done: true });

    expect(again).toEqual({ status: "done" });
    expect(repo.state.events).toHaveLength(1);
  });

  it("403s when the link is read-only", async () => {
    const task = makeShareTask({ project_id: PROJECT });
    const { deps, repo } = build(makeShareLink({ project_id: PROJECT, can_complete: false }), [
      task,
    ]);

    expect(await statusOf(completeShareTask(deps, ctx(), task.id, { done: true }))).toBe(403);
    expect(repo.state.events).toHaveLength(0);
  });

  it("404s for a task in another project — indistinguishable from a missing one", async () => {
    const mine = makeShareTask({ project_id: PROJECT });
    const theirs = makeShareTask({ project_id: "22222222-2222-4222-8222-222222222222" });
    const { deps, repo } = build(link, [mine, theirs]);

    expect(await statusOf(completeShareTask(deps, ctx(), theirs.id, { done: true }))).toBe(404);
    expect(repo.state.tasks[1]?.status).toBe("todo");
  });

  it("404s for a task id that is not on a task_list link", async () => {
    const listed = makeShareTask({});
    const other = makeShareTask({});
    const { deps } = build(
      makeShareLink({ scope: "task_list", project_id: null, task_ids: [listed.id] }),
      [listed, other],
    );

    expect(await statusOf(completeShareTask(deps, ctx(), other.id, { done: true }))).toBe(404);
  });

  it("404s for a task id that does not exist", async () => {
    const { deps } = build(link, []);
    expect(
      await statusOf(
        completeShareTask(deps, ctx(), "33333333-3333-4333-8333-333333333333", { done: true }),
      ),
    ).toBe(404);
  });

  it("410s on a revoked link before it looks at the task", async () => {
    const task = makeShareTask({ project_id: PROJECT });
    const { deps, repo } = build(
      makeShareLink({ project_id: PROJECT, revoked_at: NOW.toISOString() }),
      [task],
    );

    expect(await statusOf(completeShareTask(deps, ctx(), task.id, { done: true }))).toBe(410);
    expect(repo.state.tasks[0]?.status).toBe("todo");
  });
});

/* -------------------------------------------------------------------------- */

describe("addShareNote", () => {
  it("writes a guest.note event with the note in the payload", async () => {
    const task = makeShareTask({ project_id: PROJECT });
    const link = makeShareLink({ project_id: PROJECT });
    const { deps, repo } = build(link, [task]);

    expect(await addShareNote(deps, ctx(), task.id, { note: "chove muito" })).toEqual({ ok: true });
    expect(repo.state.events[0]).toMatchObject({
      task_id: task.id,
      type: GUEST_NOTE_EVENT,
      actor: `guest:${link.id}`,
      payload: { note: "chove muito" },
    });
    expect(repo.state.links[0]?.uses).toBe(1);
  });

  it("403s on a read-only link", async () => {
    const task = makeShareTask({ project_id: PROJECT });
    const { deps } = build(makeShareLink({ project_id: PROJECT, can_complete: false }), [task]);

    expect(await statusOf(addShareNote(deps, ctx(), task.id, { note: "olá" }))).toBe(403);
  });

  it("404s for an out-of-scope task", async () => {
    const other = makeShareTask({ project_id: "22222222-2222-4222-8222-222222222222" });
    const { deps } = build(makeShareLink({ project_id: PROJECT }), [other]);

    expect(await statusOf(addShareNote(deps, ctx(), other.id, { note: "olá" }))).toBe(404);
  });
});

/* -------------------------------------------------------------------------- */

describe("rate limiting", () => {
  function request(body?: unknown, ip = "198.51.100.4"): Request {
    return new Request("http://localhost/api/share/x", {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": `10.9.9.9, ${ip}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  it("429s with Retry-After once the read budget is spent", async () => {
    const { deps } = build(makeShareLink({ project_id: PROJECT }));

    for (let i = 0; i < SHARE_RATE_LIMITS.read.limit; i += 1) {
      const ok = await handleShareView(deps, request(), TOKEN);
      expect(ok.status).toBe(200);
    }

    const blocked = await handleShareView(deps, request(), TOKEN);
    expect(blocked.status).toBe(429);
    expect(blocked.headers["retry-after"]).toBe("60");
    expect(blocked.body).toMatchObject({ error: { code: "rate_limited" } });
  });

  it("keys the IP budget on the hop our proxy wrote, so two clients are independent", async () => {
    const { deps } = build(makeShareLink({ project_id: PROJECT }));
    const half = SHARE_RATE_LIMITS.read.limit / 2;

    // The first hop is whatever the client claims; the last is the address our proxy saw.
    for (let i = 0; i < half; i += 1) {
      expect((await handleShareView(deps, request(undefined, "198.51.100.4"), TOKEN)).status).toBe(
        200,
      );
      expect((await handleShareView(deps, request(undefined, "198.51.100.9"), TOKEN)).status).toBe(
        200,
      );
    }
  });

  it("does not give a new budget for a new claimed address", async () => {
    const { deps } = build(makeShareLink({ project_id: PROJECT }));
    const claimed = (index: number) =>
      new Headers({ "x-forwarded-for": `203.0.113.${index}, 198.51.100.4` });
    const keys = new Set([1, 2, 3].map((index) => requestContext(claimed(index), TOKEN).ip));
    expect(keys).toEqual(new Set(["198.51.100.4"]));
    expect(requestContext(new Headers(), TOKEN).ip).toBe("unknown");
    expect(deps).toBeDefined();
  });

  it("also limits per token, so rotating the source IP does not lift the block", async () => {
    const { deps } = build(makeShareLink({ project_id: PROJECT }));

    for (let i = 0; i < SHARE_RATE_LIMITS.read.limit; i += 1) {
      await handleShareView(deps, request(undefined, `198.51.100.${i}`), TOKEN);
    }

    const blocked = await handleShareView(deps, request(undefined, "203.0.113.200"), TOKEN);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ error: { code: "rate_limited" } });
  });

  it("applies the tighter write budget to completions", async () => {
    const task = makeShareTask({ project_id: PROJECT });
    const { deps } = build(makeShareLink({ project_id: PROJECT }), [task]);

    for (let i = 0; i < SHARE_RATE_LIMITS.write.limit; i += 1) {
      const ok = await handleShareComplete(deps, request({ done: true }), TOKEN, task.id);
      expect(ok.status).toBe(200);
    }

    const blocked = await handleShareComplete(deps, request({ done: true }), TOKEN, task.id);
    expect(blocked.status).toBe(429);
    expect(blocked.headers["retry-after"]).toBe("60");
  });
});

/* -------------------------------------------------------------------------- */

describe("outcome wrappers", () => {
  function post(body: unknown): Request {
    return new Request("http://localhost/api/share/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  it("422s on a body that fails the contract schema", async () => {
    const task = makeShareTask({ project_id: PROJECT });
    const { deps } = build(makeShareLink({ project_id: PROJECT }), [task]);

    const outcome = await handleShareComplete(deps, post({ done: "sim" }), TOKEN, task.id);
    expect(outcome.status).toBe(422);
    expect(outcome.body).toMatchObject({ error: { code: "validation_failed" } });
  });

  it("400s on a body that is not JSON", async () => {
    const task = makeShareTask({ project_id: PROJECT });
    const { deps } = build(makeShareLink({ project_id: PROJECT }), [task]);

    const outcome = await handleShareComplete(deps, post("{nope"), TOKEN, task.id);
    expect(outcome.status).toBe(400);
  });

  it("413s on a body over the 64 KB cap", async () => {
    const task = makeShareTask({ project_id: PROJECT });
    const { deps } = build(makeShareLink({ project_id: PROJECT }), [task]);

    const outcome = await handleShareNote(deps, post({ note: "a".repeat(70_000) }), TOKEN, task.id);
    expect(outcome.status).toBe(413);
  });

  it("logs the link id on a successful view and never the token", async () => {
    const link = makeShareLink({ project_id: PROJECT });
    const { deps } = build(link);

    const outcome = await handleShareView(deps, new Request("http://localhost/x"), TOKEN);
    expect(outcome.log).toEqual({
      route: "share.view",
      status: 200,
      link_id: link.id,
      task_id: null,
      error: null,
    });
    expect(JSON.stringify(outcome.log)).not.toContain(TOKEN);
  });
});

/* -------------------------------------------------------------------------- */

describe("resolveShareForPage", () => {
  it("maps each failure onto a renderable state instead of throwing", async () => {
    const valid = build(makeShareLink({ project_id: PROJECT }));
    expect((await resolveShareForPage(valid.deps, ctx())).kind).toBe("ok");

    const unknown = build(makeShareLink({ project_id: PROJECT }));
    expect((await resolveShareForPage(unknown.deps, ctx(generateShareToken()))).kind).toBe(
      "not_found",
    );

    const revoked = build(makeShareLink({ project_id: PROJECT, revoked_at: NOW.toISOString() }));
    expect(await resolveShareForPage(revoked.deps, ctx())).toEqual({
      kind: "gone",
      reason: "revoked",
    });

    const expired = build(
      makeShareLink({ project_id: PROJECT, expires_at: "2026-01-01T00:00:00.000Z" }),
    );
    expect(await resolveShareForPage(expired.deps, ctx())).toEqual({
      kind: "gone",
      reason: "expired",
    });

    const broken = build(makeShareLink({ project_id: PROJECT }));
    expect((await resolveShareForPage({ ...broken.deps, pepper: undefined }, ctx())).kind).toBe(
      "error",
    );
  });

  it("reports rate_limited once the read budget is spent", async () => {
    const { deps } = build(makeShareLink({ project_id: PROJECT }));
    for (let i = 0; i < SHARE_RATE_LIMITS.read.limit; i += 1) {
      await resolveShareForPage(deps, ctx());
    }
    expect((await resolveShareForPage(deps, ctx())).kind).toBe("rate_limited");
  });
});
