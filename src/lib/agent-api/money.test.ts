/**
 * @vitest-environment node
 *
 * ADR-0032 D5a — Atlas reads money for the person it answers, and cannot carry an amount to where
 * people without that right read. Who may see what is the database's part
 * (supabase/tests/163-project-money.test.sql).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";
import type { ErrorEnvelope } from "@/lib/contracts";
import { createMemoryIngestRepository } from "@/lib/ingest/memory-repository";
import { handleIngest } from "@/lib/ingest/service";

import type { AgentDeps } from "./http";
import { createMemoryAgentRepository, type MemoryAgentRepository } from "./memory-repository";
import {
  handleReadMoney,
  writtenAmounts,
  type AgentMoneyStore,
  type AgentMoneyResponse,
  type MoneyRead,
} from "./money";
import { handleComment, handleCreateNote, handlePatchTask } from "./service";

const KEY = generateApiKey();
const KEY_ID = "44444444-4444-4444-8444-444444444444";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_ID = "22222222-2222-4222-8222-222222222222";
const TASK_ID = "33333333-3333-4333-8333-333333333331";
const NOW = new Date("2026-12-27T10:00:00.000Z");

const ANSWER: MoneyRead = {
  ok: true,
  lines_limit: 100,
  projects: [
    {
      project: { id: PROJECT_ID, slug: "casa-azul", name: "Casa Azul", archived: false },
      currency: "EUR",
      agreed_value: 48213.77,
      income: { planned: 0, invoiced: 24106.88, paid: 24106.89 },
      cost: { planned: 300, invoiced: 0, paid: 0 },
      note_md: null,
      lines: [],
      lines_total: 0,
    },
  ],
};

let scopes: string[];
let agentId: string | null;
let answer: MoneyRead;
let shown: readonly number[];
let repo: MemoryAgentRepository;
let money: { [K in keyof AgentMoneyStore]: ReturnType<typeof vi.fn<AgentMoneyStore[K]>> };

beforeEach(() => {
  agentId = AGENT_ID;
  scopes = ["ingest", "agent:read", "agent:act", "tasks:any", "money:read"];
  answer = ANSWER;
  shown = [48213.77, 24106.88, 24106.89, 300];
  repo = createMemoryAgentRepository({
    projects: [{ id: PROJECT_ID, slug: "casa-azul", name: "Casa Azul" }],
    tasks: [{ id: TASK_ID, title: "Cobrar", project_id: PROJECT_ID }],
  });
  money = {
    read: vi.fn<AgentMoneyStore["read"]>(async () => answer),
    recent: vi.fn<AgentMoneyStore["recent"]>(async () => shown),
  };
});

const lookupApiKey: AgentDeps["lookupApiKey"] = (hash) =>
  hash === hashApiKey(KEY)
    ? { id: KEY_ID, name: "atlas", scopes, revoked_at: null, suspended_at: null, agent_id: agentId }
    : null;
const deps = (): AgentDeps => ({ repo, money, lookupApiKey, now: () => NOW });

const get = (query = ""): Request =>
  new Request(`https://x.test/api/agent/money${query}`, {
    headers: { authorization: `Bearer ${KEY}` },
  });
const send = (body: unknown, method = "POST"): Request =>
  new Request("https://x.test/api/agent/x", {
    method,
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const reason = (body: unknown) => (body as ErrorEnvelope).error.details;

describe("GET /api/agent/money", () => {
  it("answers for one project, by slug", async () => {
    const outcome = await handleReadMoney(deps(), get("?project=casa-azul"));
    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ projects: [{ agreed_value: 48213.77 }] });
    expect(money.read).toHaveBeenCalledWith(KEY_ID, PROJECT_ID);
  });

  it("answers for every project the person may see", async () => {
    expect((await handleReadMoney(deps(), get())).status).toBe(200);
    expect(money.read).toHaveBeenCalledWith(KEY_ID, null);
  });

  it("asks for the scope before anything is read", async () => {
    scopes = ["agent:read", "agent:act"];
    expect((await handleReadMoney(deps(), get())).status).toBe(403);
    expect(money.read).not.toHaveBeenCalled();
  });

  it("refuses without a key, and a query it does not know", async () => {
    expect((await handleReadMoney(deps(), new Request("https://x.test/"))).status).toBe(401);
    expect((await handleReadMoney(deps(), get("?person=somebody"))).status).toBe(422);
  });

  it("gives one answer for a project that is not there and one the person may not see", async () => {
    const missing = await handleReadMoney(deps(), get("?project=nada"));
    answer = { ok: false, reason: "nothing_to_see" };
    const hidden = await handleReadMoney(deps(), get("?project=casa-azul"));
    expect(missing.status).toBe(404);
    expect(hidden).toMatchObject({ status: 404, body: missing.body });
  });

  it.each(["money_not_allowed", "no_person"] as const)("is a 403 when %s", async (why) => {
    answer = { ok: false, reason: why };
    const outcome = await handleReadMoney(deps(), get());
    expect(outcome.status).toBe(403);
    expect(reason(outcome.body)).toEqual({ reason: why });
  });
});

describe("an amount it was given", () => {
  const refused = { reason: "amount_outside_money" };

  it("is refused in a comment, a task and a note", async () => {
    for (const outcome of [
      await handleComment(deps(), send({ note_md: "Falta receber 24.106,88 €" }), TASK_ID),
      await handlePatchTask(deps(), send({ title: "Cobrar 24106.88" }, "PATCH"), TASK_ID),
      await handleCreateNote(deps(), send({ body_md: "Valor: €48,213.77" }), "casa-azul"),
    ]) {
      expect(outcome.status).toBe(403);
      expect(reason(outcome.body)).toEqual(refused);
    }
  });

  it("is refused through ingest too", async () => {
    const outcome = await handleIngest(
      { repo: createMemoryIngestRepository(), money, lookupApiKey, now: () => NOW },
      send({
        type: "task.create",
        idempotency_key: "money-test-1",
        payload: { title: "Cobrar 24 106,88 €" },
      }),
    );
    expect(outcome.status).toBe(403);
    expect(reason(outcome.body)).toEqual(refused);
  });

  it("goes into a note filed under Money", async () => {
    const outcome = await handleCreateNote(
      deps(),
      send({ body_md: "Valor: 48.213,77 €", money: true }),
      "casa-azul",
    );
    expect(outcome.status).toBe(201);
  });

  it("does not stop a text without it", async () => {
    expect(
      (await handleComment(deps(), send({ note_md: "Cobrar a segunda metade" }), TASK_ID)).status,
    ).toBe(200);
  });

  it("does not go through when the amounts cannot be read", async () => {
    money.recent.mockRejectedValue(new Error("down"));
    expect((await handleComment(deps(), send({ note_md: "olá" }), TASK_ID)).status).toBe(500);
  });
});

describe("writtenAmounts", () => {
  it("finds the ones in the note and in the labels", () => {
    const [project] = (ANSWER as AgentMoneyResponse).projects;
    const line = {
      id: TASK_ID,
      kind: "income",
      status: "planned",
      label: "FT 2026/123, fase 2 (1.250,50 €)",
      amount: 1,
      issued_on: null,
      due_on: null,
      paid_on: null,
    } as const;
    expect(
      writtenAmounts([
        { ...project!, note_md: "acordado 35000, desconto de 900 €", lines: [line] },
      ]),
    ).toEqual([35000, 900, 1250.5]);
  });
});

describe("a key without money:read", () => {
  beforeEach(() => {
    scopes = ["agent:read", "agent:act"];
  });

  it("is still checked: the owner may have just switched it off", async () => {
    const outcome = await handleComment(deps(), send({ note_md: "24.106,88 €" }), TASK_ID);
    expect(outcome.status).toBe(403);
  });

  it("is not looked up when it belongs to no agent, which can never have had the scope", async () => {
    agentId = null;
    const outcome = await handleComment(deps(), send({ note_md: "24.106,88 €" }), TASK_ID);
    expect(outcome.status).toBe(200);
    expect(money.recent).not.toHaveBeenCalled();
  });

  it("cannot file a note under Money", async () => {
    const outcome = await handleCreateNote(
      deps(),
      send({ body_md: "x", money: true }),
      "casa-azul",
    );
    expect(outcome.status).toBe(403);
  });
});
