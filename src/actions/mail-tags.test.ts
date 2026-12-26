import { beforeEach, describe, expect, it, vi } from "vitest";

/** `src/actions/mail-tags.ts`, with the chainable client stand-in of `./crm.test.ts`. */
const getAdminUser = vi.fn();
const createClient = vi.fn();
const loadMailCredentials = vi.fn();
const locateMessage = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/mail/accounts", () => ({ loadMailCredentials }));
vi.mock("@/lib/mail/imap", () => ({ locateMessage }));

const actions = await import("./mail-tags");

const ACC = "11111111-1111-4111-8111-111111111111";
const TAG = "22222222-2222-4222-8222-222222222222";

type Result = { data: unknown; error: { code?: string; message: string } | null };
type Op = {
  table: string;
  insert?: unknown;
  upsert?: unknown;
  update?: unknown;
  delete?: true;
  eq?: [string, unknown][];
  in?: unknown;
};

function mockSupabase(results: Result[]) {
  const queue = [...results];
  const ops: Op[] = [];
  let current: Op = { table: "" };
  const next = () => queue.shift() ?? { data: null, error: null };
  const builder: Record<string, unknown> = {
    insert: (v: unknown) => ((current.insert = v), builder),
    upsert: (v: unknown) => ((current.upsert = v), builder),
    update: (v: unknown) => ((current.update = v), builder),
    delete: () => ((current.delete = true), builder),
    select: () => builder,
    eq: (c: string, v: unknown) => ((current.eq ??= []).push([c, v]), builder),
    in: (_c: string, v: unknown) => ((current.in = v), builder),
    order: () => builder,
    limit: () => builder,
    maybeSingle: () => Promise.resolve(next()),
    then: (resolve: (r: Result) => unknown) => Promise.resolve(next()).then(resolve),
  };
  createClient.mockResolvedValue({
    from: vi.fn((table: string) => {
      current = { table };
      ops.push(current);
      return builder;
    }),
  });
  return ops;
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue({ id: "a", email: "a@x.example" });
});

describe("mail tags (ADR-0028 D5)", () => {
  it("refuses without an admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    expect((await actions.listMailTags()).ok).toBe(false);
  });

  it("names a duplicate tag in the refusal", async () => {
    mockSupabase([{ data: null, error: { code: "23505", message: "dup" } }]);
    expect(await actions.createMailTag("  Cliente ")).toEqual({
      ok: false,
      error: { code: "validation_failed", message: "Já existe a etiqueta «Cliente»." },
    });
  });

  it("tags a message by account + Message-ID with its headers, idempotently", async () => {
    const ops = mockSupabase([{ data: null, error: null }]);
    const r = await actions.tagMessage(
      {
        accountId: ACC,
        messageId: "<m1@x.example>",
        mailbox: "INBOX",
        uid: 42,
        fromAddr: "tomas@fennimoor.example",
        subject: "Orçamento",
      },
      TAG,
    );
    expect(r).toEqual({ ok: true });
    expect(ops[0]).toMatchObject({
      table: "mail_message_tags",
      upsert: {
        account_id: ACC,
        message_id: "<m1@x.example>",
        tag_id: TAG,
        mailbox: "INBOX",
        uid: 42,
        from_addr: "tomas@fennimoor.example",
        subject: "Orçamento",
        sent_at: null,
      },
    });
  });

  it("refuses a message without a Message-ID", async () => {
    mockSupabase([]);
    expect(
      (await actions.tagMessage({ accountId: ACC, messageId: "", mailbox: "INBOX", uid: 1 }, TAG))
        .ok,
    ).toBe(false);
  });

  it("maps the listed messages to their tags, ignoring the same Message-ID in another account", async () => {
    mockSupabase([
      {
        data: [
          { account_id: ACC, message_id: "<m1@x.example>", tag_id: TAG },
          {
            account_id: "99999999-9999-4999-8999-999999999999",
            message_id: "<m1@x.example>",
            tag_id: "x",
          },
        ],
        error: null,
      },
    ]);
    const r = await actions.tagsForMessages([{ accountId: ACC, messageId: "<m1@x.example>" }]);
    expect(r).toEqual({ ok: true, byMessage: { [`${ACC} <m1@x.example>`]: [TAG] } });
  });

  it("finds a moved message by Message-ID and updates the stored hint", async () => {
    loadMailCredentials.mockResolvedValue({ id: ACC });
    locateMessage.mockResolvedValue({ mailbox: "Archive", uid: 900 });
    const ops = mockSupabase([{ data: null, error: null }]);
    const r = await actions.locateTaggedMessage({
      accountId: ACC,
      messageId: "<m1@x.example>",
      mailbox: "INBOX",
      uid: 42,
    });
    expect(r).toEqual({ ok: true, ref: { accountId: ACC, mailbox: "Archive", uid: 900 } });
    expect(ops[0]).toMatchObject({
      table: "mail_message_tags",
      update: { mailbox: "Archive", uid: 900 },
    });

    locateMessage.mockResolvedValue(null);
    expect(
      await actions.locateTaggedMessage({
        accountId: ACC,
        messageId: "<m1@x.example>",
        mailbox: "INBOX",
        uid: 42,
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });
});
