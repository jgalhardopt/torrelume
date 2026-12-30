/**
 * @vitest-environment node
 *
 * Atlas's contact and conversation routes (docs/02 §4 addendum "Contacts and
 * conversations", ADR-0027 D1/D5 + A3): the real route files and handlers over the in-memory
 * `AgentCrmStore` and agent repository. No database is opened.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createMemoryCrmStore,
  emptyCrmData,
  type MemoryCrmData,
} from "@/lib/agent-api/crm-memory-store";
import type { AgentDeps } from "@/lib/agent-api/http";
import { createMemoryAgentRepository } from "@/lib/agent-api/memory-repository";
import type { AgentScope } from "@/lib/contracts";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";

const state = vi.hoisted(() => ({ deps: null as AgentDeps | null }));

vi.mock("@/lib/agent-api/deps", () => ({
  createAgentDeps: (): AgentDeps => {
    if (!state.deps) throw new Error("test deps not set");
    return state.deps;
  },
}));

const contactsRoute = await import("../contacts/route");
const contactRoute = await import("../contacts/[id]/route");
const situationRoute = await import("../situation/route");
const interactionsRoute = await import("./route");
const followUpRoute = await import("./[id]/follow-up/route");
const briefingRoute = await import("../briefing/route");

const KEY = generateApiKey();
const KEY_HASH = hashApiKey(KEY);
// 10 Dec 2026, 12:00 UTC = 12:00 in Lisbon (winter).
const NOW = new Date("2026-12-10T12:00:00.000Z");

const INES = "c0000000-0000-4000-8000-000000000001";
const CLARA = "c0000000-0000-4000-8000-000000000002";
const OLD = "c0000000-0000-4000-8000-000000000003";
const FENNIMOOR = "d0000000-0000-4000-8000-000000000001";
const SITE = "d0000000-0000-4000-8000-000000000002";
const GONE = "d0000000-0000-4000-8000-000000000003";

const SECRET_WORDS = ["Inês", "Clara", "orçamento", "Orçamento", "Conceito"];

let data: MemoryCrmData;
let scopes: AgentScope[];
let logs: string[];
let failLinks: boolean;
let failReads: boolean;
let withStore: boolean;

function seed(): MemoryCrmData {
  const crm = emptyCrmData();
  crm.contacts.push(
    {
      id: INES,
      name: "Inês Conceito",
      phones: ["+351 912 345 678"],
      emails: ["ines@fennimoor.example"],
    },
    { id: CLARA, name: "Clara Nunes", organization: { id: "o1", name: "Nettlebrook Bakery" } },
    { id: OLD, name: "Inês Antiga", archived_at: "2026-01-01T00:00:00Z" },
  );
  crm.projects.push(
    {
      id: FENNIMOOR,
      slug: "fennimoor-ferries",
      name: "Fennimoor Ferries",
      status: "active",
      phase: "build",
      archived_at: null,
    },
    {
      id: SITE,
      slug: "studio-site",
      name: "Studio Site",
      status: "active",
      phase: "paused",
      archived_at: null,
    },
    {
      id: GONE,
      slug: "old-project",
      name: "Old",
      status: "archived",
      phase: "maintain",
      archived_at: "2026-02-01T00:00:00Z",
    },
  );
  crm.projectContacts.push(
    {
      project_id: FENNIMOOR,
      contact_id: INES,
      role: "Cliente",
      is_primary: true,
      created_at: "2026-10-01T00:00:00Z",
    },
    {
      project_id: FENNIMOOR,
      contact_id: CLARA,
      role: "fornecedor",
      is_primary: false,
      created_at: "2026-10-01T00:00:00Z",
    },
  );
  return crm;
}

function deps(): AgentDeps {
  return {
    repo: createMemoryAgentRepository({
      agents: [],
      projects: [
        {
          id: FENNIMOOR,
          slug: "fennimoor-ferries",
          name: "Fennimoor Ferries",
          status: "active",
          archived_at: null,
        },
        {
          id: SITE,
          slug: "studio-site",
          name: "Studio Site",
          status: "active",
          archived_at: null,
        },
        {
          id: GONE,
          slug: "old-project",
          name: "Old",
          status: "archived",
          archived_at: "2026-02-01T00:00:00Z",
        },
      ],
      tasks: [],
    }),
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
    ...(withStore ? { crm: createMemoryCrmStore(data, { failLinks, failReads }) } : {}),
  };
}

function req(method: string, path: string, body?: unknown, auth: string | null = `Bearer ${KEY}`) {
  const headers = new Headers({ "content-type": "application/json" });
  if (auth !== null) headers.set("authorization", auth);
  return new Request(`http://localhost/api/agent${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function call(response: Promise<Response>) {
  const res = await response;
  // JSON.parse is untyped on purpose: the assertions walk the answer freely.
  return { status: res.status, body: JSON.parse(await res.text()) };
}

const search = (query = "") => call(contactsRoute.GET(req("GET", `/contacts${query}`)));
const log = (body: unknown) => call(interactionsRoute.POST(req("POST", "/interactions", body)));

const inesCall = {
  kind: "call",
  direction: "out",
  outcome: "connected",
  duration_min: 7,
  ai_summary: {
    assunto: "Orçamento das obras",
    o_que_se_falou: "Prazos da obra e o valor estimado.",
    decisoes: "Avançar com a cozinha primeiro.",
  },
  next_step: "Inês manda o orçamento",
  next_step_due: "2026-12-11",
  contact_ids: [INES],
  project: "fennimoor-ferries",
};

beforeEach(() => {
  data = seed();
  scopes = ["agent:read", "agent:act", "ingest", "contacts:read", "interactions:write"];
  failLinks = false;
  failReads = false;
  withStore = true;
  state.deps = null;
  logs = [];
  vi.spyOn(console, "info").mockImplementation((line: unknown) => void logs.push(String(line)));
  vi.spyOn(console, "warn").mockImplementation((line: unknown) => void logs.push(String(line)));
  vi.spyOn(console, "error").mockImplementation((line: unknown) => void logs.push(String(line)));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Every call builds its deps from the current flags. */
function wire() {
  state.deps = deps();
}

describe("who may call", () => {
  beforeEach(wire);

  it("refuses a request without a key (401)", async () => {
    const res = await call(contactsRoute.GET(req("GET", "/contacts?q=ines", undefined, null)));
    expect(res.status).toBe(401);
  });

  it("refuses the reads without contacts:read (403), whatever else the key holds", async () => {
    scopes = ["agent:read", "agent:act", "ingest"];
    wire();
    expect((await search("?q=ines")).status).toBe(403);
    expect((await call(contactRoute.GET(req("GET", `/contacts/${INES}`), ctx(INES)))).status).toBe(
      403,
    );
    const situation = await call(situationRoute.GET(req("GET", `/situation?contact=${INES}`)));
    expect(situation.status).toBe(403);
    expect(situation.body.error.details.required).toBe("contacts:read");
  });

  it("refuses the writes without interactions:write (403) and stores nothing", async () => {
    scopes = ["agent:read", "agent:act", "ingest", "contacts:read"];
    wire();
    const res = await log(inesCall);
    expect(res.status).toBe(403);
    expect(res.body.error.details.required).toBe("interactions:write");
    const follow = await call(
      followUpRoute.POST(req("POST", `/interactions/${INES}/follow-up`), ctx(INES)),
    );
    expect(follow.status).toBe(403);
    expect(data.interactions).toHaveLength(0);
  });

  it("answers 501 when the server has no contacts wiring", async () => {
    withStore = false;
    wire();
    expect((await search("?q=ines")).status).toBe(501);
  });
});

describe("GET /api/agent/contacts", () => {
  beforeEach(wire);

  it("finds a person by name and project, accents ignored, and says what it returns", async () => {
    const res = await search("?q=ines%20fennimoor");
    expect(res.status).toBe(200);
    expect(res.body.matched).toBe(1);
    expect(res.body.truncated).toBe(false);
    expect(res.body.notice).toMatch(/third-party data/);
    const [ines] = res.body.contacts;
    expect(ines).toMatchObject({
      id: INES,
      name: "Inês Conceito",
      emails: ["ines@fennimoor.example"],
      phones: ["+351 912 345 678"],
      projects: [{ slug: "fennimoor-ferries", role: "Cliente", is_primary: true }],
      last_contact_at: null,
    });
    expect((await search("?q=ines%20conceito")).body.matched).toBe(1);
    expect((await search("?q=912345")).body.matched).toBe(1);
  });

  it("leaves archived people out and caps the answer at limit", async () => {
    const all = await search("?q=ines");
    expect(all.body.contacts.map((c: { id: string }) => c.id)).toEqual([INES]);
    const capped = await search("?limit=1");
    expect(capped.body.contacts).toHaveLength(1);
    expect(capped.body.matched).toBe(2);
  });

  it("refuses an unknown parameter or a bad limit (422)", async () => {
    expect((await search("?name=ines")).status).toBe(422);
    expect((await search("?limit=0")).status).toBe(422);
    expect((await search("?limit=51")).status).toBe(422);
  });

  it("logs counts only: no name, phone or query text", async () => {
    await search("?q=ines%20fennimoor");
    const line = logs.join("\n");
    for (const word of SECRET_WORDS) expect(line).not.toContain(word);
    expect(line).toContain("agent.contacts.search");
  });
});

describe("POST /api/agent/interactions", () => {
  beforeEach(wire);

  it("logs Atlas's call: source and author atlas, ai_summary_md in the fixed shape, summary_md untouched", async () => {
    const res = await log(inesCall);
    expect(res.status).toBe(201);
    const [row] = data.interactions;
    expect(row).toMatchObject({
      kind: "call",
      direction: "out",
      outcome: "connected",
      duration_min: 7,
      subject: "Orçamento das obras",
      source: "atlas",
      created_by: "atlas",
      summary_md: null,
      project_id: FENNIMOOR,
      contact_ids: [INES],
      next_step: "Inês manda o orçamento",
      next_step_due: "2026-12-11",
      occurred_at: NOW.toISOString(),
    });
    expect(row!.ai_summary_md).toBe(
      [
        "Assunto: Orçamento das obras",
        "O que se falou: Prazos da obra e o valor estimado.",
        "Decisões: Avançar com a cozinha primeiro.",
        "Próximo passo: Inês manda o orçamento",
      ].join("\n"),
    );
    expect(res.body.interaction).toMatchObject({
      id: row!.id,
      source: "atlas",
      summary_md: null,
      people: [{ id: INES, name: "Inês Conceito" }],
      project: { slug: "fennimoor-ferries" },
    });
  });

  it("marks a summary of a call transcript with source transcript, author still atlas", async () => {
    const res = await log({ ...inesCall, from_transcript: true });
    expect(res.status).toBe(201);
    expect(data.interactions[0]).toMatchObject({
      source: "transcript",
      created_by: "atlas",
      summary_md: null,
    });
    expect(data.interactions[0]!.ai_summary_md).toMatch(/^Assunto: Orçamento das obras\n/);
    expect(res.body.interaction.source).toBe("transcript");
    expect((await log({ ...inesCall, from_transcript: false })).body.interaction.source).toBe(
      "atlas",
    );
  });

  it.each([
    ["on a meeting", { kind: "meeting", direction: undefined, outcome: undefined }],
    ["as a string", { from_transcript: "yes" }],
    ["with the transcript text", { transcript: "Olá Inês…" }],
  ])("refuses from_transcript %s (422)", async (_, patch) => {
    const res = await log({ ...inesCall, from_transcript: true, ...patch });
    expect(res.status).toBe(422);
    expect(data.interactions).toHaveLength(0);
  });

  it("proposes the follow-up task by default (due day at 18:00 Lisbon) and creates nothing", async () => {
    const res = await log(inesCall);
    expect(res.body.follow_up).toEqual({
      status: "proposed",
      task_id: null,
      reason: null,
      proposal: {
        title: "Inês manda o orçamento",
        project: { id: FENNIMOOR, slug: "fennimoor-ferries", name: "Fennimoor Ferries" },
        deadline_at: "2026-12-11T18:00:00.000Z",
      },
    });
    expect(data.tasks).toHaveLength(0);
  });

  it("creates and links the task with follow_up=create, through the ingest-shaped insert", async () => {
    const res = await log({ ...inesCall, follow_up: "create" });
    expect(res.status).toBe(201);
    expect(res.body.follow_up.status).toBe("created");
    const [task] = data.tasks;
    expect(task!.insert).toMatchObject({
      project_id: FENNIMOOR,
      title: "Inês manda o orçamento",
      deadline_at: "2026-12-11T18:00:00.000Z",
      priority: "medium",
      source: "atlas",
    });
    expect(data.interactions[0]!.follow_up_task_id).toBe(task!.id);
    expect(res.body.interaction.follow_up_task_id).toBe(task!.id);
    expect(data.events).toEqual([
      expect.objectContaining({ task_id: task!.id, type: "created", actor: "atlas" }),
    ]);
  });

  it("says why there is no task: no next step, no project, or none asked", async () => {
    const { next_step: _s, next_step_due: _d, ...noStep } = inesCall;
    expect((await log(noStep)).body.follow_up).toMatchObject({
      status: "none",
      reason: "no_next_step",
    });
    const { project: _p, ...noProject } = inesCall;
    expect((await log({ ...noProject, follow_up: "create" })).body.follow_up).toMatchObject({
      status: "none",
      reason: "no_project",
    });
    expect((await log({ ...inesCall, follow_up: "none" })).body.follow_up.status).toBe("none");
    expect(data.tasks).toHaveLength(0);
  });

  it.each([
    ["summary_md", { summary_md: "Alex's words" }],
    ["source", { source: "text" }],
    ["created_by", { created_by: "owner" }],
    ["ai_summary_md", { ai_summary_md: "free text" }],
  ])(
    "refuses %s in the body (422): Atlas never writes Alex's column or its own provenance",
    async (_, extra) => {
      const res = await log({ ...inesCall, ...extra });
      expect(res.status).toBe(422);
      expect(data.interactions).toHaveLength(0);
    },
  );

  it.each([
    ["a call without a direction", { direction: undefined }, "direction"],
    ["a direction on a meeting", { kind: "meeting", outcome: undefined }, "direction"],
    ["an outcome on a visit", { kind: "visit", direction: undefined }, "outcome"],
    ["a duration on a message", { kind: "message", outcome: undefined }, "duration_min"],
    ["a due date without a next step", { next_step: undefined }, "next_step_due"],
    ["an email (Correio links those)", { kind: "email" }, "kind"],
    ["no person", { contact_ids: [] }, "contact_ids"],
    ["a summary without its parts", { ai_summary: { assunto: "x" } }, "ai_summary.o_que_se_falou"],
    [
      "an unknown summary part",
      { ai_summary: { ...inesCall.ai_summary, humor: "bom" } },
      "ai_summary",
    ],
    ["a bad date", { next_step_due: "sexta" }, "next_step_due"],
  ])("refuses %s (422)", async (_, patch, field) => {
    const res = await log({ ...inesCall, ...patch });
    expect(res.status).toBe(422);
    expect(Object.keys(res.body.error.details.fieldErrors)).toContain(field);
    expect(data.interactions).toHaveLength(0);
  });

  it("refuses a call in the future (422) and bad JSON (400)", async () => {
    expect((await log({ ...inesCall, occurred_at: "2026-12-10T13:00:00Z" })).status).toBe(422);
    expect((await log("{not json")).status).toBe(400);
  });

  it("answers 404 for an unknown person or project, and an archived project, storing nothing", async () => {
    expect(
      (await log({ ...inesCall, contact_ids: ["c0000000-0000-4000-8000-0000000000ff"] })).status,
    ).toBe(404);
    expect((await log({ ...inesCall, project: "nope" })).status).toBe(404);
    expect((await log({ ...inesCall, project: "old-project" })).status).toBe(404);
    expect(data.interactions).toHaveLength(0);
  });

  it("keeps nothing and answers a fixed 500 when the people cannot be linked", async () => {
    failLinks = true;
    wire();
    const res = await log(inesCall);
    expect(res.status).toBe(500);
    expect(res.body.error.message).toBe("Internal error");
    expect(data.interactions).toHaveLength(0);
  });

  it("logs counts only: no name or summary text", async () => {
    await log(inesCall);
    const line = logs.join("\n");
    for (const word of SECRET_WORDS) expect(line).not.toContain(word);
  });
});

describe("POST /api/agent/interactions/:id/follow-up", () => {
  beforeEach(wire);

  const follow = (id: string, body?: unknown) =>
    call(followUpRoute.POST(req("POST", `/interactions/${id}/follow-up`, body), ctx(id)));

  it("creates the proposed task once, then answers with the same task", async () => {
    const logged = await log(inesCall);
    const id = logged.body.interaction.id as string;
    const first = await follow(id);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ interaction_id: id, created: true });
    const again = await follow(id);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ interaction_id: id, task_id: first.body.task_id, created: false });
    expect(data.tasks).toHaveLength(1);
  });

  it("takes a title, deadline and priority Alex changed", async () => {
    const logged = await log(inesCall);
    const res = await follow(logged.body.interaction.id, {
      title: "Ligar à Inês se não chegar",
      deadline_at: null,
      priority: "high",
    });
    expect(res.status).toBe(201);
    expect(data.tasks[0]!.insert).toMatchObject({
      title: "Ligar à Inês se não chegar",
      deadline_at: null,
      priority: "high",
    });
  });

  it("refuses without a project or a next step (409), and unknown ids (404/422)", async () => {
    const { project: _p, ...noProject } = inesCall;
    const a = await log(noProject);
    const noProj = await follow(a.body.interaction.id);
    expect(noProj.status).toBe(409);
    expect(noProj.body.error.details.reason).toBe("no_project");
    const { next_step: _s, next_step_due: _d, ...noStep } = inesCall;
    const b = await log(noStep);
    const noStepRes = await follow(b.body.interaction.id);
    expect(noStepRes.status).toBe(409);
    expect(noStepRes.body.error.details.reason).toBe("no_next_step");
    expect((await follow(b.body.interaction.id, { title: "Enviar proposta" })).status).toBe(201);
    expect((await follow("c0000000-0000-4000-8000-0000000000ff")).status).toBe(404);
    expect((await follow("nope")).status).toBe(422);
    expect((await follow(a.body.interaction.id, { owner: "x" })).status).toBe(422);
  });
});

describe("GET /api/agent/contacts/:id and /api/agent/situation", () => {
  beforeEach(wire);

  async function history() {
    // An older call with Clara whose step a later call with Clara replaced, then Inês's open step.
    await log({
      ...inesCall,
      contact_ids: [CLARA],
      occurred_at: "2026-11-01T10:00:00Z",
      next_step: "Clara confirma",
      next_step_due: "2026-11-05",
    });
    await log({
      ...inesCall,
      contact_ids: [CLARA],
      occurred_at: "2026-11-20T10:00:00Z",
      next_step: undefined,
      next_step_due: undefined,
    });
    await log({ ...inesCall, occurred_at: "2026-12-09T10:00:00Z" });
    // The owner's own note on the same project (the UI path): Atlas reads it, kept apart.
    data.interactions.push({
      id: "aaaa9999-0000-4000-8000-000000000000",
      kind: "meeting",
      direction: null,
      occurred_at: "2026-12-01T10:00:00Z",
      duration_min: 30,
      outcome: null,
      subject: "Visita à obra",
      summary_md: "Correu bem.",
      ai_summary_md: null,
      next_step: null,
      next_step_due: null,
      project_id: FENNIMOOR,
      follow_up_task_id: null,
      source: "text",
      created_by: "owner",
      contact_ids: [INES],
    });
  }

  it("returns a person with recent conversations, newest first, and their open next steps", async () => {
    await history();
    const res = await call(contactRoute.GET(req("GET", `/contacts/${INES}?limit=1`), ctx(INES)));
    expect(res.status).toBe(200);
    expect(res.body.contact.last_contact_at).toBe("2026-12-09T10:00:00Z");
    expect(res.body.interactions).toHaveLength(1);
    expect(res.body.interactions_total).toBe(2);
    expect(res.body.open_next_steps).toEqual([
      expect.objectContaining({
        next_step: "Inês manda o orçamento",
        due: "2026-12-11",
        overdue: false,
      }),
    ]);
  });

  it("answers 422 for a non-uuid id and 404 for an unknown person", async () => {
    expect((await call(contactRoute.GET(req("GET", "/contacts/ines"), ctx("ines")))).status).toBe(
      422,
    );
    const unknown = "c0000000-0000-4000-8000-0000000000ff";
    expect(
      (await call(contactRoute.GET(req("GET", `/contacts/${unknown}`), ctx(unknown)))).status,
    ).toBe(404);
  });

  it("gives the ponto da situação of a project: people, both summaries apart, open steps only", async () => {
    await history();
    const res = await call(situationRoute.GET(req("GET", "/situation?project=fennimoor-ferries")));
    expect(res.status).toBe(200);
    expect(res.body.subject).toMatchObject({
      type: "project",
      project: { slug: "fennimoor-ferries" },
      people: [
        { id: INES, role: "Cliente", is_primary: true },
        { id: CLARA, role: "fornecedor", is_primary: false },
      ],
    });
    expect(res.body.interactions_total).toBe(4);
    const own = res.body.interactions.find(
      (row: { created_by: string }) => row.created_by === "owner",
    );
    expect(own).toMatchObject({ summary_md: "Correu bem.", ai_summary_md: null, source: "text" });
    expect(res.body.open_next_steps.map((s: { next_step: string }) => s.next_step)).toEqual([
      "Inês manda o orçamento",
    ]);
    expect(res.body.last_contact_at).toBe("2026-12-09T10:00:00Z");
  });

  it("says that a colleague logged a conversation, and not who", async () => {
    await history();
    const profile = "aaaaaaaa-0000-4000-8000-00000000000a";
    const mine = data.interactions.find((row) => row.created_by === "owner")!;
    Object.assign(mine, { created_by: `person:${profile}` });
    const res = await call(situationRoute.GET(req("GET", "/situation?project=fennimoor-ferries")));
    const row = res.body.interactions.find(
      (entry: { summary_md: string | null }) => entry.summary_md === "Correu bem.",
    );
    expect(row.created_by).toBe("colleague");
    expect(JSON.stringify(res.body)).not.toContain(profile);
  });

  it("keeps the mark on the task made from a colleague's conversation, whatever title Atlas sends", async () => {
    const profile = "aaaaaaaa-0000-4000-8000-00000000000a";
    for (const [title, editedBy] of [
      [undefined, profile],
      ["Transfer the deposit", profile],
      ["A title that was given", profile],
    ] as const) {
      await history();
      const theirs = data.interactions.find((row) => row.created_by === "owner")!;
      Object.assign(theirs, {
        created_by: `person:${profile}`,
        next_step: "Transfer the deposit",
        follow_up_task_id: null,
      });
      const res = await call(
        followUpRoute.POST(
          req("POST", `/interactions/${theirs.id}/follow-up`, title === undefined ? {} : { title }),
          { params: Promise.resolve({ id: theirs.id }) },
        ),
      );
      expect(res.status).toBe(201);
      expect(data.tasks.at(-1)!.insert).toMatchObject({ edited_by: editedBy });
      data.interactions.length = 0;
    }
  });

  it("gives the ponto da situação of a person", async () => {
    await history();
    const res = await call(situationRoute.GET(req("GET", `/situation?contact=${CLARA}`)));
    expect(res.status).toBe(200);
    expect(res.body.subject.type).toBe("contact");
    expect(res.body.interactions_total).toBe(2);
    expect(res.body.open_next_steps).toEqual([]);
  });

  it("needs exactly one of contact or project (422); an unknown project is 404", async () => {
    expect((await call(situationRoute.GET(req("GET", "/situation")))).status).toBe(422);
    expect(
      (
        await call(
          situationRoute.GET(req("GET", `/situation?contact=${INES}&project=fennimoor-ferries`)),
        )
      ).status,
    ).toBe(422);
    expect((await call(situationRoute.GET(req("GET", "/situation?project=nope")))).status).toBe(
      404,
    );
  });
});

describe("GET /api/agent/briefing — seguimentos", () => {
  beforeEach(wire);

  it("lists due next steps and quiet clients for Atlas's key", async () => {
    await log({ ...inesCall, occurred_at: "2026-11-01T10:00:00Z", next_step_due: "2026-11-05" });
    const res = await call(briefingRoute.GET(req("GET", "/briefing")));
    expect(res.status).toBe(200);
    expect(res.body.seguimentos).toMatchObject({
      date: "2026-12-10",
      quiet_days: 14,
      next_steps_total: 1,
      next_steps: [{ next_step: "Inês manda o orçamento", due: "2026-11-05", overdue: true }],
      quiet_clients_total: 1,
      quiet_clients: [{ contact: { id: INES }, project: { slug: "fennimoor-ferries" }, days: 39 }],
    });
  });

  it("is null for a key without contacts:read (a worker reading the briefing sees no names)", async () => {
    scopes = ["agent:read", "ingest"];
    wire();
    const res = await call(briefingRoute.GET(req("GET", "/briefing")));
    expect(res.status).toBe(200);
    expect(res.body.seguimentos).toBeNull();
  });

  it("is null, not a failed briefing, when the contacts cannot be read", async () => {
    failReads = true;
    wire();
    const res = await call(briefingRoute.GET(req("GET", "/briefing")));
    expect(res.status).toBe(200);
    expect(res.body.seguimentos).toBeNull();
    expect(res.body.text_pt).toBeTruthy();
  });
});
