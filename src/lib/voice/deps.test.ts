// @vitest-environment node
/**
 * The Atlas agent wiring (`deps.ts`): the in-process key opens only Atlas's live key row,
 * read fresh; the service layer runs with it; the mail wiring is absent; and `resumo_do_dia` never
 * marks Atlas's pending notifications as delivered.
 */
import { describe, expect, it, vi } from "vitest";

import { hashApiKey } from "@/lib/crypto/hash";

import { agentRequest, atlasOnlyLookup, processKey } from "./atlas-agent";

vi.mock("server-only", () => ({}));
const markNotificationsDelivered = vi.fn(async () => undefined);
vi.mock("@/lib/agent-api/deps", () => ({
  createAgentDeps: () => ({
    repo: { markNotificationsDelivered, touchApiKey: async () => undefined },
    now: () => new Date(),
    mail: { gate: "MAIL" },
    mailDigest: async () => ({ secret: true }),
    lookupApiKey: async () => ({
      id: "real",
      name: "x",
      scopes: [],
      revoked_at: null,
      suspended_at: null,
      agent_id: null,
    }),
  }),
}));
const seen: Record<string, unknown>[] = [];
vi.mock("@/lib/agent-api/service", async (original) => ({
  ...(await original<typeof import("@/lib/agent-api/service")>()),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handleBriefing: vi.fn(async (deps: Record<string, any>, request: Request) => {
    seen.push(deps);
    const record = await deps.lookupApiKey(
      hashApiKey(request.headers.get("authorization")!.slice(7)),
    );
    await deps.repo.markNotificationsDelivered(["n1"], "now", "briefing");
    return { status: record === null ? 401 : 200, body: { key: record?.name ?? null } };
  }),
}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({}) }));

const { createAtlasAgent } = await import("./deps");

function fakeClient(row: Record<string, unknown> | null) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    is: () => chain,
    order: () => chain,
    limit: async () => ({ data: row === null ? [] : [row], error: null }),
    maybeSingle: async () => ({ data: { id: "agent-atlas" }, error: null }),
  };
  return { from: () => chain } as never;
}

describe("atlasOnlyLookup", () => {
  it("only the process key finds anything, and what it finds is Atlas's key as read now", async () => {
    const key = processKey();
    expect(key).toMatch(/^gsk_[A-Za-z0-9_-]{32}$/);
    const load = vi.fn(async () => ({
      id: "k",
      name: "atlas",
      scopes: ["agent:act"],
      revoked_at: null,
      suspended_at: null,
      agent_id: "a",
    }));
    const lookup = atlasOnlyLookup(key, load);
    expect(await lookup(hashApiKey(key))).toMatchObject({ name: "atlas" });
    expect(await lookup(hashApiKey(processKey()))).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
    const request = agentRequest(key, "tasks.patch", { body: { title: "x" } });
    expect(request.method).toBe("PATCH");
    expect(request.headers.get("authorization")).toBe(`Bearer ${key}`);
  });
});

describe("createAtlasAgent", () => {
  it("runs the service layer as Atlas's live key, without mail wiring, never marking notifications", async () => {
    const agent = createAtlasAgent(
      fakeClient({
        id: "k1",
        name: "atlas",
        scopes: ["agent:read"],
        revoked_at: null,
        suspended_at: null,
        agent_id: "agent-atlas",
      }),
    );
    const reply = await agent.invoke("briefing");
    expect(reply).toEqual({ status: 200, body: { key: "atlas" } });
    expect(markNotificationsDelivered).not.toHaveBeenCalled();
    expect(seen[0]).not.toHaveProperty("mail");
    expect(seen[0]).not.toHaveProperty("mailDigest");
  });

  it("no live Atlas key: the service layer sees an unknown key (401)", async () => {
    const agent = createAtlasAgent(fakeClient(null));
    expect((await agent.invoke("briefing")).status).toBe(401);
  });
});
