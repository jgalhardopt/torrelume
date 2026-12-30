/**
 * @vitest-environment node
 *
 * `GET /api/agent/briefing` (docs/02 §4): what Atlas gets, and what it
 * stops getting once a `notify` decision has been read out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type ApiScope, type ErrorEnvelope } from "@/lib/contracts";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";

import { agentBriefingSchema, TEXT_PT_MAX, type AgentBriefing } from "./briefing";
import type { AgentDeps } from "./http";
import {
  createMemoryAgentRepository,
  makeAgentTask,
  type MemoryAgentRepository,
} from "./memory-repository";
import { briefing, handleBriefing } from "./service";

const KEY = generateApiKey();
const KEY_HASH = hashApiKey(KEY);
/** 11:00 in Lisbon (WEST, UTC+1) on 16 September 2026. */
const NOW = new Date("2026-09-16T10:00:00.000Z");

const TORRELUME = "11111111-1111-4111-8111-111111111111";
const SITE = "11111111-1111-4111-8111-111111111112";
const HITL_ID = "33333333-3333-4333-8333-333333333331";
const URGENT_ID = "33333333-3333-4333-8333-333333333332";
const OVERDUE_ID = "33333333-3333-4333-8333-333333333333";
const TODAY_ID = "33333333-3333-4333-8333-333333333334";
const TOMORROW_ID = "33333333-3333-4333-8333-333333333335";
const LATER_ID = "33333333-3333-4333-8333-333333333336";
const CLOSED_ID = "33333333-3333-4333-8333-333333333337";
const APPROVAL_ID = "55555555-5555-4555-8555-555555555551";
const STALE_APPROVAL_ID = "55555555-5555-4555-8555-555555555552";
const DECISION_ID = "66666666-6666-4666-8666-666666666661";

let repo: MemoryAgentRepository;
let scopes: ApiScope[];

function seed(): MemoryAgentRepository {
  return createMemoryAgentRepository({
    agents: [{ id: "22222222-2222-4222-8222-222222222222", slug: "hermes-builder", kind: "ai" }],
    projects: [
      { id: TORRELUME, slug: "torrelume", name: "torrelume" },
      { id: SITE, slug: "site", name: "Site" },
    ],
    tasks: [
      {
        id: HITL_ID,
        title: "Aprovar a transferência do domínio para outro fornecedor",
        project_id: TORRELUME,
        priority: "high",
        is_ai_blocker: true,
        assignee_type: "admin",
      },
      { id: URGENT_ID, title: "Repor o webhook", project_id: TORRELUME, priority: "urgent" },
      {
        id: OVERDUE_ID,
        title: "Fatura do servidor",
        project_id: SITE,
        deadline_at: "2026-09-15T09:00:00.000Z",
      },
      {
        id: TODAY_ID,
        title: "Responder ao cliente",
        project_id: TORRELUME,
        deadline_at: "2026-09-16T20:00:00.000Z",
      },
      {
        id: TOMORROW_ID,
        title: "Rever o plano",
        project_id: SITE,
        deadline_at: "2026-09-17T12:00:00.000Z",
      },
      {
        id: LATER_ID,
        title: "Auditoria final",
        project_id: SITE,
        deadline_at: "2026-09-30T12:00:00.000Z",
      },
      { id: CLOSED_ID, title: "Já feito", project_id: TORRELUME, status: "done" },
    ],
    approvals: [
      { id: APPROVAL_ID, task_id: HITL_ID, question: "Transfiro o domínio?" },
      // Pending, but its task is closed: nothing left for the owner to answer.
      { id: STALE_APPROVAL_ID, task_id: CLOSED_ID, question: "Já não interessa" },
    ],
    notifications: [
      {
        id: DECISION_ID,
        task_id: URGENT_ID,
        verdict: "notify",
        summary: "Webhook em baixo desde as 08:00",
        action: "Verificar o Caddy",
      },
    ],
  });
}

function deps(): AgentDeps {
  return {
    repo,
    now: () => NOW,
    lookupApiKey: (hash) =>
      hash === KEY_HASH
        ? {
            id: "44444444-4444-4444-8444-444444444444",
            name: "atlas",
            scopes,
            revoked_at: null,
            suspended_at: null,
            agent_id: null,
          }
        : null,
  };
}

function get(auth: string | null = `Bearer ${KEY}`): Request {
  const headers = new Headers();
  if (auth !== null) headers.set("authorization", auth);
  return new Request("http://localhost/api/agent/briefing", { headers });
}

beforeEach(() => {
  repo = seed();
  scopes = ["agent:read"];
});

describe("briefing content", () => {
  let result: AgentBriefing;

  beforeEach(async () => {
    result = await briefing(deps());
  });

  it("matches the contract shape", () => {
    expect(() => agentBriefingSchema.parse(result)).not.toThrow();
    expect(result.generated_at).toBe(NOW.toISOString());
  });

  it("lists open HITL approvals with their task, and drops the ones on closed tasks", () => {
    expect(result.approvals.map((approval) => approval.id)).toEqual([APPROVAL_ID]);
    expect(result.approvals[0]?.task.id).toBe(HITL_ID);
    expect(result.approvals[0]?.options).toEqual(["approve", "reject"]);
  });

  it("says in the spoken summary when the title it quotes is a colleague's", async () => {
    expect(result.text_pt).not.toContain("palavras de um colega");
    for (const task of repo.state.tasks) task.edited_by = "99999999-9999-4999-8999-999999999999";
    const outcome = await handleBriefing(deps(), get());
    expect(agentBriefingSchema.parse(outcome.body).text_pt).toContain("nas palavras de um colega:");
  });

  it("separates urgent, overdue, due today and the 48 h window", () => {
    expect(result.urgent_tasks.map((task) => task.id)).toEqual([URGENT_ID]);
    expect(result.urgent_tasks[0]?.colleague_text).toBe(false);
    expect(result.overdue.map((task) => task.id)).toEqual([OVERDUE_ID]);
    expect(result.due_today.map((task) => task.id)).toEqual([TODAY_ID]);
    // `due_soon` is the contract's "< 48 h" window and contains today's deadlines;
    // anything already past is in `overdue`, and 30 September is out of range.
    expect(result.due_soon.map((task) => task.id)).toEqual([TODAY_ID, TOMORROW_ID]);
  });

  it("counts pending and HITL work per project, busiest first", () => {
    expect(result.projects).toEqual([
      { id: TORRELUME, slug: "torrelume", name: "torrelume", pending: 3, hitl: 1 },
      { id: SITE, slug: "site", name: "Site", pending: 3, hitl: 0 },
    ]);
  });

  it("returns the undelivered notify decisions", () => {
    expect(result.notifications).toEqual([
      {
        decision_id: DECISION_ID,
        task_id: URGENT_ID,
        verdict: "notify",
        summary: "Webhook em baixo desde as 08:00",
        action: "Verificar o Caddy",
        colleague_text: false,
        created_at: expect.any(String),
      },
    ]);
  });

  it("says when what Atlas noted about a task was made from a colleague's words", async () => {
    for (const notification of repo.state.notifications) {
      notification.task = { edited_by: "99999999-9999-4999-8999-999999999999" };
    }
    const [notification] = (await briefing(deps())).notifications;
    expect(notification).toMatchObject({ colleague_text: true });
    expect(JSON.stringify(notification)).not.toContain("99999999");
  });

  it("sorts each list by absolute urgency", async () => {
    const blocked = "33333333-3333-4333-8333-333333333338";
    repo.state.tasks.push(
      makeAgentTask({
        id: blocked,
        title: "Urgente e bloqueada",
        project_id: TORRELUME,
        priority: "urgent",
        is_ai_blocker: true,
      }),
    );
    const resorted = await briefing(deps());

    // HITL first, then the plain urgent task (docs/02 §4, docs/03 §5).
    expect(resorted.urgent_tasks.map((task) => task.id)).toEqual([blocked, URGENT_ID]);
    // Deadlines inside the window run soonest-first.
    expect(resorted.due_soon.map((task) => task.id)).toEqual([TODAY_ID, TOMORROW_ID]);
  });
});

describe("notify delivery", () => {
  it("marks the decisions delivered through the briefing channel when Atlas reads them", async () => {
    await handleBriefing(deps(), get());
    expect(repo.state.notifications[0]).toMatchObject({
      notified_at: NOW.toISOString(),
      channel: "briefing",
    });
  });

  it("does not repeat them on the next briefing", async () => {
    await handleBriefing(deps(), get());
    const second = await handleBriefing(deps(), get());
    expect((second.body as AgentBriefing).notifications).toEqual([]);
  });

  it("shows them to any other key that may read, without using them up", async () => {
    const reader: AgentDeps = {
      ...deps(),
      lookupApiKey: () => ({
        id: "44444444-4444-4444-8444-444444444445",
        name: "dashboard",
        scopes,
        revoked_at: null,
        suspended_at: null,
        agent_id: null,
      }),
    };
    const read = await handleBriefing(reader, get());
    expect((read.body as AgentBriefing).notifications).toHaveLength(1);
    expect(repo.state.notifications[0]?.notified_at).toBeNull();
    const atlas = await handleBriefing(deps(), get());
    expect((atlas.body as AgentBriefing).notifications).toHaveLength(1);
  });
});

describe("a full board", () => {
  it("counts every open task per project and keeps a low-priority deadline past the 500th", async () => {
    const id = (n: number) => `77777777-7777-4777-8777-${String(n).padStart(12, "0")}`;
    repo = createMemoryAgentRepository({
      projects: [{ id: TORRELUME, slug: "torrelume", name: "torrelume" }],
      tasks: [
        ...Array.from({ length: 700 }, (_, index) => ({
          id: id(index),
          project_id: TORRELUME,
          priority: "high" as const,
        })),
        {
          id: id(700),
          project_id: TORRELUME,
          priority: "low" as const,
          deadline_at: "2026-09-16T18:00:00Z",
        },
      ],
    });
    const result = await briefing(deps());
    expect(result.projects).toEqual([expect.objectContaining({ pending: 701, hitl: 0 })]);
    expect(result.due_today.map((task) => task.id)).toEqual([id(700)]);
  });

  it("leaves out archived tasks and everything in an archived project", async () => {
    repo.state.projects.find((project) => project.id === TORRELUME)!.archived_at =
      "2026-09-01T00:00:00Z";
    repo.state.tasks.find((task) => task.id === OVERDUE_ID)!.archived_at = "2026-09-01T00:00:00Z";
    const result = await briefing(deps());
    expect(result.urgent_tasks).toEqual([]);
    expect(result.approvals).toEqual([]);
    expect(result.overdue).toEqual([]);
    expect(result.projects.map((project) => project.slug)).toEqual(["site"]);
    expect(result.text_pt).not.toContain("caixa de entrada");
  });
});

describe("the owner's day", () => {
  afterEach(() => vi.unstubAllEnvs());

  // 10:00 UTC on 16 September: 06:00 in New York, 22:00 in Auckland.
  it.each([
    ["Europe/Lisbon", [TODAY_ID]],
    ["America/New_York", [TODAY_ID]],
    // 20:00 UTC is already the morning of the 17th in Auckland.
    ["Pacific/Auckland", []],
  ])("due_today follows the instance's zone: %s", async (zone, expected) => {
    vi.stubEnv("APP_TIMEZONE", zone);
    expect((await briefing(deps())).due_today.map((task) => task.id)).toEqual(expected);
  });
});

describe("text_pt", () => {
  it("summarises the board in pt-PT inside the spoken-length budget", async () => {
    const result = await briefing(deps());

    expect(result.text_pt.length).toBeLessThanOrEqual(TEXT_PT_MAX);
    expect(result.text_pt).toContain("1 aprovação pendente");
    expect(result.text_pt).toContain("1 tarefa urgente");
    expect(result.text_pt).toContain("1 fora de prazo");
    expect(result.text_pt).toContain("1 com prazo hoje");
    expect(result.text_pt).toContain("1 aviso do Atlas");
    expect(result.text_pt).toContain("«Aprovar a transferência do domínio para outro fornecedor»");
  });

  it("says so when there is nothing to report", async () => {
    repo = createMemoryAgentRepository();
    const result = await briefing(deps());

    expect(result.text_pt).toBe(
      "Tudo em ordem: sem aprovações pendentes, tarefas urgentes ou prazos nas próximas 48 horas.",
    );
    expect(result.approvals).toEqual([]);
    expect(result.projects).toEqual([]);
  });

  it("stays within 600 characters with a long board", async () => {
    repo = createMemoryAgentRepository({
      projects: Array.from({ length: 12 }, (_, index) => ({
        id: `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`,
        slug: `projeto-${index}`,
        name: `Projeto com um nome muito comprido número ${index}`,
      })),
      tasks: Array.from({ length: 40 }, (_, index) => ({
        id: `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`,
        title: `Tarefa com um título deliberadamente longo para esticar o resumo ${index}`,
        priority: "urgent" as const,
        project_id: `11111111-1111-4111-8111-${String(index % 12).padStart(12, "0")}`,
      })),
    });

    const result = await briefing(deps());
    expect(result.text_pt.length).toBeLessThanOrEqual(TEXT_PT_MAX);
    expect(result.text_pt).toContain("40 tarefas urgentes");
  });
});

describe("GET /api/agent/briefing", () => {
  it("answers 200 with the briefing", async () => {
    const outcome = await handleBriefing(deps(), get());
    expect(outcome.status).toBe(200);
    expect(() => agentBriefingSchema.parse(outcome.body)).not.toThrow();
    expect(outcome.log).toMatchObject({ route: "agent.briefing", status: 200, source: "atlas" });
  });

  it("401s without a key and leaves the decisions undelivered", async () => {
    const outcome = await handleBriefing(deps(), get(null));
    expect(outcome.status).toBe(401);
    expect((outcome.body as ErrorEnvelope).error.code).toBe("unauthorized");
    expect(repo.state.notifications[0]?.notified_at).toBeNull();
  });

  it("403s when the key lacks agent:read", async () => {
    scopes = ["agent:act"];
    const outcome = await handleBriefing(deps(), get());
    expect(outcome.status).toBe(403);
    expect(repo.state.notifications[0]?.notified_at).toBeNull();
  });
});
