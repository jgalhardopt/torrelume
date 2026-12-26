/**
 * @vitest-environment node
 *
 * Atlas creates and edits people (docs/02 §4 addendum "Contacts and conversations";
 * ADR-0027 A5): the real route files and handlers over the in-memory `AgentCrmStore`.
 * No database is opened; the database's side (the scope guard, the author column) is pgTAP
 * `121-atlas-contact-writes`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { idempotentContactId } from "@/lib/agent-api/crm-contacts";
import {
  createMemoryCrmStore,
  emptyCrmData,
  type MemoryCrmData,
  type MemoryCrmOptions,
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

const contactsRoute = await import("./route");
const contactRoute = await import("./[id]/route");

const ATLAS_KEY = generateApiKey();
const WORKER_KEY = generateApiKey();
const ATLAS_KEY_ID = "44444444-4444-4444-8444-444444444444";
const ATLAS_AGENT = "55555555-5555-4555-8555-555555555555";
// 11 Dec 2026, 12:00 UTC = 12:00 in Lisbon (winter).
const NOW = new Date("2026-12-11T12:00:00.000Z");

const TOMAS = "c0000000-0000-4000-8000-000000000001";
const CLARA = "c0000000-0000-4000-8000-000000000002";
const OLD = "c0000000-0000-4000-8000-000000000003";
const FENNIMOOR_ORG = "e0000000-0000-4000-8000-000000000001";
const OLD_ORG = "e0000000-0000-4000-8000-000000000002";
const NOBODY = "c0000000-0000-4000-8000-0000000000ff";

/**
 * Words that must never reach a log line (names, addresses, numbers, notes). Whole phone numbers,
 * not their first digits: a log line also carries a random request id and a timestamp.
 */
const SECRET_WORDS = [
  "Tomas",
  "Ines",
  "ines@",
  "tomas@",
  "912 345 678",
  "912345678",
  "934 000 111",
  "934000111",
  "Fennimoor",
  "orçamento",
];

let data: MemoryCrmData;
let scopes: AgentScope[];
let options: MemoryCrmOptions;
let logs: string[];

function seed(): MemoryCrmData {
  const crm = emptyCrmData();
  crm.organizations.push(
    { id: FENNIMOOR_ORG, name: "Fennimoor Ferries" },
    { id: OLD_ORG, name: "Antiga Lda", archived_at: "2026-01-01T00:00:00Z" },
  );
  crm.contacts.push(
    {
      id: TOMAS,
      name: "Tomas Vidal",
      phones: ["+351 912 345 678"],
      emails: ["tomas@fennimoor.example", "tomas.v@webmail.example"],
      organization: { id: FENNIMOOR_ORG, name: "Fennimoor Ferries" },
      notes_md: "Prefere chamadas de manhã.",
    },
    { id: CLARA, name: "Clara Nunes", emails: ["clara@nettlebrook.example"] },
    {
      id: OLD,
      name: "Tomas Antigo",
      phones: ["934 000 111"],
      emails: ["antigo@exemplo.example"],
      archived_at: "2026-01-01T00:00:00Z",
    },
  );
  return crm;
}

function deps(withStore = true): AgentDeps {
  return {
    repo: createMemoryAgentRepository({ agents: [], projects: [], tasks: [] }),
    now: () => NOW,
    lookupApiKey: (hash) =>
      hash === hashApiKey(ATLAS_KEY)
        ? {
            id: ATLAS_KEY_ID,
            name: "atlas",
            scopes,
            revoked_at: null,
            suspended_at: null,
            agent_id: ATLAS_AGENT,
          }
        : hash === hashApiKey(WORKER_KEY)
          ? {
              id: "66666666-6666-4666-8666-666666666666",
              name: "hermes:dev",
              scopes: ["ingest", "agent:read"],
              revoked_at: null,
              suspended_at: null,
              agent_id: "77777777-7777-4777-8777-777777777777",
            }
          : null,
    ...(withStore ? { crm: createMemoryCrmStore(data, options) } : {}),
  };
}

function req(method: string, path: string, body?: unknown, key: string | null = ATLAS_KEY) {
  const headers = new Headers({ "content-type": "application/json" });
  if (key !== null) headers.set("authorization", `Bearer ${key}`);
  return new Request(`http://localhost/api/agent${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function call(response: Promise<Response>) {
  const res = await response;
  return { status: res.status, body: JSON.parse(await res.text()) };
}

const create = (body: unknown, key: string | null = ATLAS_KEY) => {
  state.deps = deps();
  return call(contactsRoute.POST(req("POST", "/contacts", body, key)));
};
const edit = (id: string, body: unknown, key: string | null = ATLAS_KEY) => {
  state.deps = deps();
  return call(contactRoute.PATCH(req("PATCH", `/contacts/${id}`, body, key), ctx(id)));
};

const ines = {
  name: "Ines Porto",
  job_title: "Diretora",
  organization_id: FENNIMOOR_ORG,
  emails: ["Ines@fennimoor.example"],
  phones: ["(+351) 961-222-333"],
  notes: "Conheci na reunião de obra.",
};

beforeEach(() => {
  data = seed();
  scopes = [
    "agent:read",
    "agent:act",
    "ingest",
    "contacts:read",
    "interactions:write",
    "contacts:write",
  ];
  options = {};
  logs = [];
  vi.spyOn(console, "info").mockImplementation((line: unknown) => void logs.push(String(line)));
  vi.spyOn(console, "warn").mockImplementation((line: unknown) => void logs.push(String(line)));
  vi.spyOn(console, "error").mockImplementation((line: unknown) => void logs.push(String(line)));
});

afterEach(() => {
  vi.restoreAllMocks();
  state.deps = null;
});

describe("who may write", () => {
  it("refuses a request without a key (401)", async () => {
    expect((await create(ines, null)).status).toBe(401);
    expect((await edit(TOMAS, { name: "X" }, null)).status).toBe(401);
  });

  it("refuses Atlas's key without contacts:write (403), even with read and log", async () => {
    scopes = ["agent:read", "agent:act", "ingest", "contacts:read", "interactions:write"];
    const created = await create(ines);
    expect(created.status).toBe(403);
    expect(created.body.error.details.required).toBe("contacts:write");
    expect((await edit(TOMAS, { name: "Tomas V." })).status).toBe(403);
    expect(data.contacts).toHaveLength(3);
    expect(data.contacts[0]!.name).toBe("Tomas Vidal");
    expect(data.audits).toHaveLength(0);
  });

  it("refuses another agent's key (403): the scope lives only on Atlas's key", async () => {
    const created = await create(ines, WORKER_KEY);
    expect(created.status).toBe(403);
    expect((await edit(TOMAS, { name: "Tomas V." }, WORKER_KEY)).status).toBe(403);
    expect(data.contacts).toHaveLength(3);
  });

  it("answers 501 when the server has no contacts wiring", async () => {
    state.deps = deps(false);
    const res = await call(contactsRoute.POST(req("POST", "/contacts", ines)));
    expect(res.status).toBe(501);
  });
});

describe("POST /api/agent/contacts", () => {
  it("creates the person by Atlas, tidied, with Atlas's dated note and one audit row", async () => {
    const res = await create(ines);
    expect(res.status).toBe(201);
    expect(res.body.created).toBe(true);
    expect(res.body.replayed).toBe(false);
    expect(res.body.organization_created).toBe(false);
    expect(res.body.contact).toMatchObject({
      name: "Ines Porto",
      job_title: "Diretora",
      organization: { id: FENNIMOOR_ORG, name: "Fennimoor Ferries" },
      emails: ["ines@fennimoor.example"],
      phones: ["+351 961 222 333"],
      archived: false,
      created_by: "atlas",
    });
    expect(res.body.notice).toMatch(/third-party data/);
    const stored = data.contacts.find((c) => c.name === "Ines Porto")!;
    expect(stored.created_by).toBe("atlas");
    expect(stored.notes_md).toBe("Atlas, 2026-12-11: Conheci na reunião de obra.");
    expect(data.audits).toEqual([
      {
        action: "contact.create",
        agent_id: ATLAS_AGENT,
        contact_id: stored.id,
        metadata: {
          via: "agent_api",
          fields: ["name", "job_title", "organization", "emails", "phones", "notes"],
          organization_id: FENNIMOOR_ORG,
          organization_created: false,
          idempotent: false,
        },
      },
    ]);
    // Field names only in the audit row, and nothing personal in the log line.
    expect(JSON.stringify(data.audits)).not.toMatch(/Ines|ines@|961[ -]?222[ -]?333|reunião/);
    for (const word of SECRET_WORDS) expect(logs.join("\n")).not.toContain(word);
    expect(logs.join("\n")).toContain("agent.contacts.create");
  });

  it("creates a person with a name only", async () => {
    const res = await create({ name: "Só Nome" });
    expect(res.status).toBe(201);
    expect(res.body.contact).toMatchObject({ emails: [], phones: [], organization: null });
    expect(data.contacts.at(-1)!.notes_md).toBeNull();
  });

  it("links an organisation named like an existing one (accents, case ignored) and creates none", async () => {
    const res = await create({ name: "Ines", organization_name: "fennimoor  FERRIES" });
    expect(res.status).toBe(201);
    expect(res.body.organization_created).toBe(false);
    expect(res.body.contact.organization.id).toBe(FENNIMOOR_ORG);
    expect(data.organizations).toHaveLength(2);
  });

  it("creates the organisation by name when none matches, marked as Atlas's", async () => {
    const res = await create({ name: "Ines", organization_name: "Quillfern Press Lda" });
    expect(res.status).toBe(201);
    expect(res.body.organization_created).toBe(true);
    expect(data.organizations).toHaveLength(3);
    expect(data.organizations[2]).toMatchObject({
      name: "Quillfern Press Lda",
      created_by: "atlas",
    });
    expect(res.body.contact.organization.name).toBe("Quillfern Press Lda");
    expect(data.audits[0]!.metadata.organization_created).toBe(true);
  });

  it("refuses an unknown organisation id (404) and creates nobody", async () => {
    const res = await create({ name: "Ines", organization_id: NOBODY });
    expect(res.status).toBe(404);
    expect(data.contacts).toHaveLength(3);
  });

  it.each([
    ["no name", { emails: ["x@y.example"] }],
    ["an empty name", { name: "  " }],
    ["a bad email", { name: "M", emails: ["não é email"] }],
    ["a bad phone", { name: "M", phones: ["abc"] }],
    [
      "six emails",
      {
        name: "M",
        emails: [
          "a@a.example",
          "b@a.example",
          "c@a.example",
          "d@a.example",
          "e@a.example",
          "f@a.example",
        ],
      },
    ],
    [
      "both organisation fields",
      { name: "M", organization_id: FENNIMOOR_ORG, organization_name: "X" },
    ],
    ["Alex's notes column", { name: "M", notes_md: "x" }],
    ["tags", { name: "M", tags: ["vip"] }],
    ["archived_at", { name: "M", archived_at: "2026-12-01T00:00:00Z" }],
    ["created_by", { name: "M", created_by: "owner" }],
    ["a project link", { name: "M", project: "fennimoor-ferries" }],
    ["a note too long", { name: "M", notes: "x".repeat(2001) }],
    ["a short idempotency key", { name: "M", idempotency_key: "abc" }],
    ["a non-boolean shared-phone flag", { name: "M", allow_shared_phone: "yes" }],
  ])("refuses %s (422) and writes nothing", async (_label, body) => {
    const res = await create(body);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("validation_failed");
    expect(data.contacts).toHaveLength(3);
    expect(data.audits).toHaveLength(0);
  });

  it("refuses bad JSON (400) and a body over 64 KB (413)", async () => {
    expect((await create("{nope")).status).toBe(400);
    expect((await create({ name: "M", notes: "x".repeat(70_000) })).status).toBe(413);
  });

  it("answers 409 contact_exists with the person's id when the email is someone's (any case)", async () => {
    const res = await create({ name: "Tomas Outro", emails: ["TOMAS@fennimoor.example"] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("conflict");
    expect(res.body.error.details).toEqual({
      reason: "contact_exists",
      contact_id: TOMAS,
      match: "email",
      archived: false,
    });
    expect(data.contacts).toHaveLength(3);
    expect(data.audits).toHaveLength(0);
  });

  it("answers 409 phone_shared with who has it when the phone is someone's, written another way", async () => {
    const res = await create({ name: "Tomas Outro", phones: ["00351 912345678"] });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({
      reason: "phone_shared",
      contact_id: TOMAS,
      name: "Tomas Vidal",
      archived: false,
    });
    expect(data.contacts).toHaveLength(3);
    expect(data.audits).toHaveLength(0);
  });

  it("says so when the person who has the phone is archived", async () => {
    const res = await create({ name: "Tomas Novo", phones: ["+351 934 000 111"] });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toMatchObject({
      reason: "phone_shared",
      contact_id: OLD,
      archived: true,
    });
  });

  it("keeps both people with allow_shared_phone, and the audit row says who had the number", async () => {
    const res = await create({
      name: "Receção Fennimoor",
      phones: ["912 345 678"],
      allow_shared_phone: true,
    });
    expect(res.status).toBe(201);
    expect(res.body.contact.phones).toEqual(["912 345 678"]);
    expect(data.contacts).toHaveLength(4);
    expect(data.contacts[0]!.phones).toEqual(["+351 912 345 678"]);
    expect(data.audits[0]!.metadata).toMatchObject({
      shared_phone_allowed: true,
      shared_phone_with: [TOMAS],
    });
  });

  it("a new phone nobody has writes no shared-phone fields in the audit row", async () => {
    await create({ name: "Ines", phones: ["213 000 000"], allow_shared_phone: true });
    expect(data.audits[0]!.metadata).not.toHaveProperty("shared_phone_allowed");
  });

  it("has no override for an email: allow_shared_phone still answers contact_exists", async () => {
    const res = await create({
      name: "Tomas Outro",
      emails: ["tomas@fennimoor.example"],
      phones: ["912 345 678"],
      allow_shared_phone: true,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toMatchObject({ reason: "contact_exists", contact_id: TOMAS });
    expect(data.contacts).toHaveLength(3);
  });

  it("answers contact_exists when the email is taken between the check and the write", async () => {
    options = { takeEmailMidWrite: { email: "ines@fennimoor.example", contact_id: CLARA } };
    const res = await create(ines);
    expect(res.status).toBe(409);
    expect(res.body.error.details).toMatchObject({ reason: "contact_exists", contact_id: CLARA });
    expect(data.contacts.some((c) => c.name === "Ines Porto")).toBe(false);
    expect(data.audits).toHaveLength(0);
  });

  it("replays the same idempotency key: 200, the same person, no duplicate, no contact_exists", async () => {
    const body = { ...ines, idempotency_key: "call-2026-12-11-ines" };
    const first = await create(body);
    expect(first.status).toBe(201);
    expect(first.body.contact.id).toBe(idempotentContactId(ATLAS_KEY_ID, body.idempotency_key));
    const again = await create(body);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect(again.body.created).toBe(false);
    expect(again.body.contact.id).toBe(first.body.contact.id);
    expect(data.contacts.filter((c) => c.name === "Ines Porto")).toHaveLength(1);
    expect(data.audits.map((a) => a.metadata.replayed ?? false)).toEqual([false, true]);
  });

  it("refuses the same idempotency key for another person (409 idempotency_conflict)", async () => {
    await create({ ...ines, idempotency_key: "call-2026-12-11-ines" });
    const res = await create({ name: "Outra", idempotency_key: "call-2026-12-11-ines" });
    expect(res.status).toBe(409);
    expect(res.body.error.details.reason).toBe("idempotency_conflict");
    expect(data.contacts).toHaveLength(4);
  });

  it("answers 500 with the fixed message when the audit row cannot be written", async () => {
    options = { failAudit: true };
    const res = await create({ ...ines, idempotency_key: "call-2026-12-11-ines" });
    expect(res.status).toBe(500);
    expect(res.body.error.message).toBe("Internal error");
    // The person stays; a retry with the key replays instead of failing on contact_exists.
    options = {};
    const again = await create({ ...ines, idempotency_key: "call-2026-12-11-ines" });
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect(data.audits).toHaveLength(1);
  });
});

describe("PATCH /api/agent/contacts/:id", () => {
  it("changes the name and job title and writes one audit row with the field names", async () => {
    const res = await edit(TOMAS, { name: "Tomas M. Vidal", job_title: "Gerente" });
    expect(res.status).toBe(200);
    expect(res.body.changed).toEqual(["name", "job_title"]);
    expect(res.body.contact).toMatchObject({ name: "Tomas M. Vidal", job_title: "Gerente" });
    expect(data.audits).toEqual([
      {
        action: "contact.update",
        agent_id: ATLAS_AGENT,
        contact_id: TOMAS,
        metadata: { via: "agent_api", fields: ["name", "job_title"], organization_created: false },
      },
    ]);
    for (const word of SECRET_WORDS) expect(logs.join("\n")).not.toContain(word);
  });

  it("clears the job title with null and takes the person out of the organisation", async () => {
    data.contacts[0]!.job_title = "Gerente";
    const res = await edit(TOMAS, { job_title: null, organization_id: null });
    expect(res.status).toBe(200);
    expect(res.body.contact).toMatchObject({ job_title: null, organization: null });
    expect(data.organizations).toHaveLength(2);
  });

  it("adds and removes emails without touching the others; the principal moves to the next", async () => {
    const res = await edit(TOMAS, {
      remove_emails: ["TOMAS@fennimoor.example"],
      add_emails: ["tomas@quillfern.example"],
    });
    expect(res.status).toBe(200);
    expect(res.body.contact.emails).toEqual(["tomas.v@webmail.example", "tomas@quillfern.example"]);
    expect(res.body.changed).toEqual(["emails"]);
  });

  it("adds and removes phones compared by digits", async () => {
    const res = await edit(TOMAS, { remove_phones: ["912345678"], add_phones: ["213 000 000"] });
    expect(res.status).toBe(200);
    expect(res.body.contact.phones).toEqual(["213 000 000"]);
  });

  it("appends Atlas's dated note below Alex's, never replacing it", async () => {
    const res = await edit(TOMAS, { notes: "Mudou de escritório." });
    expect(res.status).toBe(200);
    expect(data.contacts[0]!.notes_md).toBe(
      "Prefere chamadas de manhã.\n\nAtlas, 2026-12-11: Mudou de escritório.",
    );
  });

  it("is idempotent: the same body twice changes nothing the second time", async () => {
    const body = {
      add_emails: ["tomas@quillfern.example"],
      add_phones: ["213 000 000"],
      notes: "Mudou.",
    };
    expect((await edit(TOMAS, body)).body.changed).toEqual(["emails", "phones", "notes"]);
    const again = await edit(TOMAS, body);
    expect(again.status).toBe(200);
    expect(again.body.changed).toEqual([]);
    expect(data.contacts[0]!.emails).toEqual([
      "tomas@fennimoor.example",
      "tomas.v@webmail.example",
      "tomas@quillfern.example",
    ]);
    expect(data.contacts[0]!.notes_md!.match(/Atlas, /g)).toHaveLength(1);
    // Every answered write leaves a row, the no-op retry too.
    expect(data.audits).toHaveLength(2);
  });

  it("links an organisation by name, creating it when none matches", async () => {
    const res = await edit(CLARA, { organization_name: "Nettlebrook Bakery" });
    expect(res.status).toBe(200);
    expect(res.body.organization_created).toBe(true);
    expect(res.body.changed).toEqual(["organization"]);
    expect(res.body.contact.organization.name).toBe("Nettlebrook Bakery");
  });

  it("refuses an email another person owns (409 email_taken with their id); nothing moves", async () => {
    const res = await edit(TOMAS, { add_emails: ["clara@nettlebrook.example"] });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ reason: "email_taken", contact_id: CLARA });
    expect(data.contacts[1]!.emails).toEqual(["clara@nettlebrook.example"]);
    expect(data.contacts[0]!.emails).toEqual([
      "tomas@fennimoor.example",
      "tomas.v@webmail.example",
    ]);
    expect(data.audits).toHaveLength(0);
  });

  it("refuses an email taken between the check and the write (409 email_taken)", async () => {
    options = { takeEmailMidWrite: { email: "tomas@quillfern.example", contact_id: CLARA } };
    const res = await edit(TOMAS, { add_emails: ["tomas@quillfern.example"] });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ reason: "email_taken", contact_id: CLARA });
  });

  it("refuses a phone another person has (409 phone_shared), and allows it with the flag", async () => {
    const refused = await edit(CLARA, { add_phones: ["+351 912 345 678"] });
    expect(refused.status).toBe(409);
    expect(refused.body.error.details).toEqual({
      reason: "phone_shared",
      contact_id: TOMAS,
      name: "Tomas Vidal",
      archived: false,
    });
    expect(data.contacts[1]!.phones ?? []).toEqual([]);
    expect(data.audits).toHaveLength(0);

    const allowed = await edit(CLARA, {
      add_phones: ["+351 912 345 678"],
      allow_shared_phone: true,
    });
    expect(allowed.status).toBe(200);
    expect(allowed.body.changed).toEqual(["phones"]);
    expect(data.audits[0]!.metadata).toMatchObject({
      fields: ["phones"],
      shared_phone_allowed: true,
      shared_phone_with: [TOMAS],
    });
  });

  it("a person's own phone is not 'shared' with themselves", async () => {
    const res = await edit(TOMAS, { add_phones: ["912345678"] });
    expect(res.status).toBe(200);
    expect(res.body.changed).toEqual([]);
  });

  it("refuses an archived person (409 contact_archived) and changes nothing", async () => {
    const res = await edit(OLD, { name: "Tomas Voltou" });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ reason: "contact_archived", contact_id: OLD });
    expect(data.contacts[2]!.name).toBe("Tomas Antigo");
  });

  it("answers 404 for nobody and 422 for a non-uuid id", async () => {
    expect((await edit(NOBODY, { name: "X" })).status).toBe(404);
    expect((await edit("tomas", { name: "X" })).status).toBe(422);
  });

  it("refuses more than five addresses in all (422)", async () => {
    const res = await edit(TOMAS, {
      add_emails: ["a@a.example", "b@a.example", "c@a.example", "d@a.example"],
    });
    expect(res.status).toBe(422);
    expect(data.contacts[0]!.emails).toHaveLength(2);
  });

  it("answers 409 notes_full when Atlas's note would pass 8000 characters", async () => {
    data.contacts[0]!.notes_md = "x".repeat(7990);
    const res = await edit(TOMAS, { notes: "Mais uma nota." });
    expect(res.status).toBe(409);
    expect(res.body.error.details.reason).toBe("notes_full");
  });

  it.each([
    ["an empty body", {}],
    ["notes_md", { notes_md: "x" }],
    ["archived_at (no unarchive)", { archived_at: null }],
    ["tags", { tags: [] }],
    ["created_by", { created_by: "atlas" }],
    ["a project", { project: "fennimoor-ferries" }],
    ["a domain", { domains: ["fennimoor.example"] }],
    ["replacing the whole list", { emails: ["x@y.example"] }],
    ["only the shared-phone flag", { allow_shared_phone: true }],
    ["an empty name", { name: "" }],
  ])("refuses %s (422)", async (_label, body) => {
    const res = await edit(TOMAS, body);
    expect(res.status).toBe(422);
    expect(data.audits).toHaveLength(0);
  });

  it("has no DELETE: a person is never removed through the Agent API", () => {
    expect("DELETE" in contactRoute).toBe(false);
    expect("DELETE" in contactsRoute).toBe(false);
  });
});
