import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `src/actions/crm-links.ts` with the real `src/lib/crm/email-link.ts` over a
 * table-aware Supabase stand-in: the admin gate, the suggestion's order (a person's projects,
 * principal and recent first, archived left out; else the organisation's by domain; the owner's own
 * mail asks the recipients), the email link (headers only, idempotent), unlinking, participants.
 */
const getAdminUser = vi.fn();
const createClient = vi.fn();
const loadMailCredentials = vi.fn();
const fetchEnvelope = vi.fn();
const locateMessage = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson: getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/mail/accounts", () => ({ loadMailCredentials }));
vi.mock("@/lib/mail/envelope", () => ({ fetchEnvelope }));
vi.mock("@/lib/mail/imap", () => ({ locateMessage }));

const actions = await import("./crm-links");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const ACC = "11111111-1111-4111-8111-111111111111";
const EVENT = "22222222-2222-4222-8222-222222222222";
const TOMAS = "33333333-3333-4333-8333-333333333333";
const CLARA = "44444444-4444-4444-8444-444444444444";
const P1 = "55555555-5555-4555-8555-555555555551";
const P2 = "55555555-5555-4555-8555-555555555552";
const P3 = "55555555-5555-4555-8555-555555555553";
const ORG = "66666666-6666-4666-8666-666666666666";
const TALK = "77777777-7777-4777-8777-777777777777";

type Result = { data: unknown; error: { code?: string; message: string } | null };
type Op = { table: string; calls: [string, unknown[]][] };

/** Each table answers from its own queue, in order; every builder call is recorded. */
function mockSupabase(answers: Record<string, Result[]>) {
  const queues = Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, [...v]]));
  const ops: Op[] = [];
  const from = vi.fn((table: string) => {
    const op: Op = { table, calls: [] };
    ops.push(op);
    const next = (): Result => queues[table]?.shift() ?? { data: [], error: null };
    const builder: Record<string, unknown> = {};
    for (const name of [
      "select",
      "insert",
      "upsert",
      "update",
      "delete",
      "eq",
      "neq",
      "in",
      "is",
      "not",
      "order",
      "limit",
    ]) {
      builder[name] = (...args: unknown[]) => (op.calls.push([name, args]), builder);
    }
    builder.maybeSingle = () => Promise.resolve(next());
    builder.then = (resolve: (value: Result) => unknown) => Promise.resolve(next()).then(resolve);
    return builder;
  });
  createClient.mockResolvedValue({ from });
  return ops;
}

const ok = (data: unknown): Result => ({ data, error: null });
const call = (ops: Op[], table: string, name: string) =>
  ops
    .find((op) => op.table === table && op.calls.some(([n]) => n === name))
    ?.calls.find(([n]) => n === name)?.[1];

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

describe("the admin gate", () => {
  it("refuses every action without an admin session and touches nothing", async () => {
    getAdminUser.mockResolvedValue(null);
    const ops = mockSupabase({});
    const ref = { accountId: ACC, mailbox: "INBOX", uid: 1 };
    const results = await Promise.all([
      actions.listPickerProjects(),
      actions.listEventLinks(EVENT),
      actions.addEventParticipants(EVENT, [TOMAS]),
      actions.removeEventParticipant(EVENT, TOMAS),
      actions.suggestProjectsForEmail({ from: "tomas@fennimoor.example", recipients: [] }),
      actions.listEmailLinks("<a@b.example>"),
      actions.linkEmailToProject(ref, P1),
      actions.unlinkEmail(TALK),
      actions.locateLinkedEmail(TALK),
    ]);
    for (const result of results) {
      expect(result).toEqual({
        ok: false,
        error: { code: "unauthorized", message: expect.any(String) },
      });
    }
    expect(ops).toHaveLength(0);
    expect(fetchEnvelope).not.toHaveBeenCalled();
  });
});

const projectRow = (
  id: string,
  name: string,
  primary: boolean,
  updated: string,
  status = "active",
) => ({
  contact_id: TOMAS,
  is_primary: primary,
  projects: { id, name, status, updated_at: updated },
});

describe("suggestProjectsForEmail", () => {
  it("a known sender: their projects, principal then most recent, archived left out", async () => {
    mockSupabase({
      mail_accounts: [ok([{ email: "alex@example.com" }])],
      contact_emails: [
        ok([{ contacts: { id: TOMAS, name: "Tomas Fennimoor", organization_id: ORG } }]),
      ],
      project_contacts: [
        ok([
          projectRow(P1, "Recente", false, "2026-12-09T00:00:00Z"),
          projectRow(P2, "Principal", true, "2026-01-01T00:00:00Z"),
          projectRow(P3, "Arquivado", true, "2026-12-10T00:00:00Z", "archived"),
        ]),
      ],
    });
    const result = await actions.suggestProjectsForEmail({
      from: "Tomas@Fennimoor.example",
      recipients: ["alex@example.com"],
    });
    expect(result).toMatchObject({
      ok: true,
      contacts: [{ id: TOMAS, name: "Tomas Fennimoor" }],
      projects: [
        { id: P2, name: "Principal", reason: "contact", via: "Tomas Fennimoor" },
        { id: P1, name: "Recente", reason: "contact" },
      ],
    });
  });

  it("incoming mail is suggested from the sender only: a cc'd contact never outranks them", async () => {
    const ops = mockSupabase({
      mail_accounts: [ok([{ email: "alex@example.com" }])],
      contact_emails: [ok([{ contacts: { id: TOMAS, name: "Tomas", organization_id: null } }])],
      project_contacts: [ok([projectRow(P1, "Do Tomas", false, "2026-12-01T00:00:00Z")])],
    });
    const result = await actions.suggestProjectsForEmail({
      from: "tomas@fennimoor.example",
      recipients: ["alex@example.com", "clara@fennimoor.example"],
    });
    expect(result).toMatchObject({ ok: true, projects: [{ id: P1 }] });
    expect(call(ops, "contact_emails", "in")).toEqual(["email", ["tomas@fennimoor.example"]]);
  });

  it("an unknown sender at a known domain: the organisation's projects", async () => {
    const ops = mockSupabase({
      mail_accounts: [ok([{ email: "alex@example.com" }])],
      contact_emails: [ok([])],
      organization_domains: [
        ok([{ organization_id: ORG, organizations: { name: "Fennimoor Ferries" } }]),
      ],
      contacts: [
        ok([{ id: CLARA, organization_id: ORG, organizations: { name: "Fennimoor Ferries" } }]),
      ],
      project_contacts: [
        ok([{ ...projectRow(P1, "Fennimoor", true, "2026-12-01T00:00:00Z"), contact_id: CLARA }]),
      ],
    });
    const result = await actions.suggestProjectsForEmail({
      from: "novo@fennimoor.example",
      recipients: [],
    });
    expect(result).toMatchObject({
      ok: true,
      contacts: [],
      projects: [{ id: P1, reason: "organization", via: "Fennimoor Ferries" }],
    });
    expect(call(ops, "organization_domains", "in")).toEqual(["domain", ["fennimoor.example"]]);
  });

  it("webmail identifies nobody; Alex's own mail asks the recipients", async () => {
    const ops = mockSupabase({
      mail_accounts: [ok([{ email: "alex@example.com" }])],
      contact_emails: [ok([])],
    });
    const result = await actions.suggestProjectsForEmail({
      from: "alex@example.com",
      recipients: [["Someone", "Gmail.com"].join("@"), "alex@example.com"],
    });
    expect(result).toEqual({ ok: true, projects: [], contacts: [] });
    expect(call(ops, "contact_emails", "in")).toEqual([
      "email",
      [["someone", "gmail.com"].join("@")],
    ]);
    expect(ops.some((op) => op.table === "organization_domains")).toBe(false);
  });
});

describe("linkEmailToProject", () => {
  const ref = { accountId: ACC, mailbox: "INBOX", uid: 42 };
  const envelope = {
    messageId: "<abc@fennimoor.example>",
    from: "tomas@fennimoor.example",
    recipients: ["alex@example.com"],
    subject: "Orçamento",
    date: "2026-12-09T10:00:00.000Z",
  };

  beforeEach(() => {
    loadMailCredentials.mockResolvedValue({ id: ACC });
    fetchEnvelope.mockResolvedValue(envelope);
  });

  it("reads the headers on the server and writes the email with its people (no body)", async () => {
    fetchEnvelope.mockResolvedValue({
      ...envelope,
      recipients: ["alex@example.com", "clara@fennimoor.example"],
    });
    const ops = mockSupabase({
      mail_accounts: [ok([{ email: "alex@example.com" }])],
      contact_emails: [ok([{ contacts: { id: TOMAS, name: "Tomas", organization_id: null } }])],
      interactions: [ok({ id: TALK })],
      interaction_contacts: [ok(null)],
    });
    expect(await actions.linkEmailToProject(ref, P1)).toEqual({
      ok: true,
      id: TALK,
      created: true,
    });
    expect(fetchEnvelope).toHaveBeenCalledWith({ id: ACC }, "INBOX", 42);
    // The people are everyone the email is with (the owner excluded), not only the sender.
    expect(call(ops, "contact_emails", "in")).toEqual([
      "email",
      ["tomas@fennimoor.example", "clara@fennimoor.example"],
    ]);
    const row = call(ops, "interactions", "insert")?.[0] as Record<string, unknown>;
    expect(row).toEqual({
      kind: "email",
      direction: "in",
      occurred_at: "2026-12-09T10:00:00.000Z",
      subject: "Orçamento",
      project_id: P1,
      mail_account_id: ACC,
      mail_message_id: "<abc@fennimoor.example>",
      mail_mailbox: "INBOX",
      mail_uid: 42,
      mail_from: "tomas@fennimoor.example",
      source: "mail",
      created_by: "owner",
    });
    expect(call(ops, "interaction_contacts", "upsert")?.[0]).toEqual([
      { interaction_id: TALK, contact_id: TOMAS },
    ]);
  });

  it("the same email on the same project again is a friendly no-op", async () => {
    const ops = mockSupabase({
      mail_accounts: [ok([{ email: "alex@example.com" }])],
      contact_emails: [ok([{ contacts: { id: TOMAS, name: "Tomas", organization_id: null } }])],
      interactions: [{ data: null, error: { code: "23505", message: "dup" } }, ok({ id: TALK })],
    });
    expect(await actions.linkEmailToProject(ref, P1)).toEqual({
      ok: true,
      id: TALK,
      created: false,
    });
    expect(ops.some((op) => op.table === "interaction_contacts")).toBe(false);
  });

  it("Alex's own message is 'out'", async () => {
    fetchEnvelope.mockResolvedValue({
      ...envelope,
      from: "alex@example.com",
      recipients: ["tomas@fennimoor.example"],
    });
    const ops = mockSupabase({
      mail_accounts: [ok([{ email: "alex@example.com" }])],
      contact_emails: [ok([])],
      interactions: [ok({ id: TALK })],
    });
    await actions.linkEmailToProject(ref, P1);
    expect(call(ops, "interactions", "insert")?.[0]).toMatchObject({ direction: "out" });
  });

  it("refuses a message without a Message-ID and writes nothing", async () => {
    fetchEnvelope.mockResolvedValue({ ...envelope, messageId: null });
    const ops = mockSupabase({});
    expect(await actions.linkEmailToProject(ref, P1)).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    expect(ops).toHaveLength(0);
  });

  it("a message gone from the folder is not found", async () => {
    fetchEnvelope.mockResolvedValue(null);
    mockSupabase({});
    expect(await actions.linkEmailToProject(ref, P1)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });
});

describe("unlinkEmail / listEmailLinks", () => {
  it("removes only an email interaction", async () => {
    const ops = mockSupabase({ interactions: [ok([{ id: TALK }])] });
    expect(await actions.unlinkEmail(TALK)).toEqual({ ok: true });
    const eqs = ops[0]!.calls.filter(([n]) => n === "eq").map(([, a]) => a);
    expect(eqs).toEqual([
      ["id", TALK],
      ["kind", "email"],
    ]);
  });

  it("says when the link is already gone", async () => {
    mockSupabase({ interactions: [ok([])] });
    expect(await actions.unlinkEmail(TALK)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });

  it("lists the projects of a Message-ID (in the stored <…> shape)", async () => {
    const ops = mockSupabase({
      interactions: [ok([{ id: TALK, project_id: P1, projects: { name: "Fennimoor" } }])],
    });
    expect(await actions.listEmailLinks("abc@fennimoor.example")).toEqual({
      ok: true,
      links: [{ interaction_id: TALK, project_id: P1, project_name: "Fennimoor" }],
    });
    expect(ops[0]!.calls).toContainEqual(["eq", ["mail_message_id", "<abc@fennimoor.example>"]]);
  });
});

describe("event participants", () => {
  it("adds people once each, never failing on someone already there", async () => {
    const ops = mockSupabase({ calendar_event_contacts: [ok(null)] });
    expect(await actions.addEventParticipants(EVENT, [TOMAS, TOMAS, CLARA])).toEqual({ ok: true });
    const [rows, options] = call(ops, "calendar_event_contacts", "upsert") as [unknown, unknown];
    expect(rows).toEqual([
      { event_id: EVENT, contact_id: TOMAS },
      { event_id: EVENT, contact_id: CLARA },
    ]);
    expect(options).toEqual({ onConflict: "event_id,contact_id", ignoreDuplicates: true });
  });

  it("lists participants by name and what was logged", async () => {
    mockSupabase({
      calendar_event_contacts: [
        ok([
          {
            contacts: {
              id: TOMAS,
              name: "Tomas",
              job_title: null,
              organizations: null,
              contact_emails: [],
            },
          },
          {
            contacts: {
              id: CLARA,
              name: "Clara",
              job_title: null,
              organizations: { name: "Fennimoor" },
              contact_emails: [{ email: "clara@fennimoor.example", is_primary: true }],
            },
          },
        ]),
      ],
      interactions: [ok([])],
    });
    const result = await actions.listEventLinks(EVENT);
    expect(result).toMatchObject({
      ok: true,
      participants: [
        {
          id: CLARA,
          name: "Clara",
          organization_name: "Fennimoor",
          email: "clara@fennimoor.example",
        },
        { id: TOMAS, name: "Tomas" },
      ],
      meetings: [],
    });
  });
});
