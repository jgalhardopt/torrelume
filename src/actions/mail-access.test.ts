/**
 * ADR-0026 D2, A3 — the owner's mail-window actions: the admin + fresh-code gate on every
 * change, the arguments the mail-grant functions get, their refusals in fixed Portuguese (never the
 * database's text), the 2-hour cap before any call, and the closing line right after "Fechar".
 * A decision here also edits the request's message from torrelume's bot.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const cookieGet = vi.fn();
const rpc = vi.fn();
const createServiceClient = vi.fn(() => ({ service: true }));
const sendClosingLines = vi.fn();
const revalidatePath = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: cookieGet }) }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc, from: fromTable }) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient }));
vi.mock("@/lib/mail/closing-line", () => ({ sendClosingLines }));
// The edit of the request's Telegram message after a decision here (the bot is real
// code; only the hand-off is watched, and `torrelumeBotConfig` reads the test's env).
const settleAfterAppDecision = vi.fn(async (_runtime: () => unknown, _grantId: string) => {});
vi.mock("@/lib/torrelume-bot/mail", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/torrelume-bot/mail")>()),
  settleAfterAppDecision,
}));

/** A PostgREST read for the getters: every filter returns the builder; awaiting gives `rows`. */
const tables: Record<string, { data: unknown; error: unknown }> = {};
function fromTable(table: string) {
  const answer = tables[table] ?? { data: [], error: null };
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "gt", "in", "is", "order", "limit", "contains"]) {
    b[m] = () => b;
  }
  b.maybeSingle = async () => ({
    data: Array.isArray(answer.data) ? (answer.data[0] ?? null) : answer.data,
    error: answer.error,
  });
  b.then = (resolve: (v: unknown) => unknown) => Promise.resolve(answer).then(resolve);
  return b;
}

const {
  closeMailWindow,
  decideMailRequest,
  getAtlasMailState,
  getMailRequest,
  getMailSentinela,
  openMailWindow,
  setAtlasAccountAccess,
} = await import("./mail-access");

const GRANT = "22222222-2222-4222-8222-222222222222";
const ACC = "11111111-1111-4111-8111-111111111111";
const FRESH = String(Date.now() - 60_000);

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(tables)) delete tables[key];
  getAdminUser.mockResolvedValue({ id: "admin", email: "alex@example.com" });
  cookieGet.mockImplementation((name: string) =>
    name === "torrelume-otp-at" ? { value: FRESH } : undefined,
  );
  rpc.mockResolvedValue({
    data: { ok: true, status: "open", expires_at: "2026-12-10T10:30:00Z" },
    error: null,
  });
  sendClosingLines.mockResolvedValue({ claimed: 1, sent: 1, skipped: 0, failed: 0 });
});

describe("the gate: admin session and a fresh email code", () => {
  const changes = [
    () => decideMailRequest({ grantId: GRANT, allow: true }),
    () => setAtlasAccountAccess({ accountId: ACC, allowed: true }),
    () => openMailWindow({ accountId: ACC }),
    () => closeMailWindow(GRANT),
  ];

  it("refuses every change without an admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    for (const run of changes) {
      expect(await run()).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses every change when the email-code mark is missing or older than its window", async () => {
    for (const mark of [undefined, { value: String(Date.now() - 8 * 24 * 60 * 60 * 1000) }]) {
      cookieGet.mockReturnValue(mark);
      for (const run of changes) {
        const r = await run();
        expect(r).toMatchObject({ ok: false, error: { code: "unauthorized" } });
        if (!r.ok) expect(r.error.message).toMatch(/código/);
      }
    }
    expect(rpc).not.toHaveBeenCalled();
    // The admin check is not even reached without the mark.
    expect(getAdminUser).not.toHaveBeenCalled();
  });

  it("reads need only the admin session", async () => {
    cookieGet.mockReturnValue(undefined);
    tables.mail_grants = { data: [], error: null };
    expect(await getMailRequest(GRANT)).toMatchObject({ ok: false, error: { code: "not_found" } });
    getAdminUser.mockResolvedValue(null);
    expect(await getMailRequest(GRANT)).toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
    expect(await getAtlasMailState()).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(await getMailSentinela()).toMatchObject({ ok: false, error: { code: "unauthorized" } });
  });
});

describe("decideMailRequest", () => {
  it("allows with the chosen length and scope, through Alex's own session", async () => {
    const r = await decideMailRequest({
      grantId: GRANT,
      allow: true,
      minutes: 60,
      scope: "headers",
    });
    expect(r).toEqual({ ok: true, status: "open", expiresAt: "2026-12-10T10:30:00Z" });
    expect(rpc).toHaveBeenCalledWith("mail_grant_decide", {
      p_grant_id: GRANT,
      p_allow: true,
      p_minutes: 60,
      p_scope: "headers",
    });
    expect(createServiceClient).not.toHaveBeenCalled();
    expect(revalidatePath).toHaveBeenCalledWith("/approvals");
  });

  it("refuses without sending a length or a scope", async () => {
    rpc.mockResolvedValue({ data: { ok: true, grant_id: GRANT, status: "refused" }, error: null });
    const r = await decideMailRequest({
      grantId: GRANT,
      allow: false,
      minutes: 60,
      scope: "content",
    });
    expect(r).toMatchObject({ ok: true, status: "refused" });
    expect(rpc).toHaveBeenCalledWith("mail_grant_decide", { p_grant_id: GRANT, p_allow: false });
  });

  it("caps the window at 2 hours before any call", async () => {
    for (const minutes of [0, 121, 1.5]) {
      expect(await decideMailRequest({ grantId: GRANT, allow: true, minutes })).toMatchObject({
        ok: false,
        error: { code: "validation_failed" },
      });
    }
    expect(await decideMailRequest({ grantId: "nope", allow: true })).toMatchObject({ ok: false });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["not_pending", /já foi decidido/],
    ["pending_expired", /expirou/],
    ["scope_wider_than_requested", /mais do que o Atlas pediu/],
    ["invalid_minutes", /2 horas/],
  ])("says %s in words", async (reason, words) => {
    rpc.mockResolvedValue({ data: { ok: false, reason }, error: null });
    const r = await decideMailRequest({ grantId: GRANT, allow: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(words);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("never shows the database's text", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: "permission denied for table mail_grants" },
    });
    const r = await decideMailRequest({ grantId: GRANT, allow: true });
    expect(r).toMatchObject({ ok: false, error: { code: "internal_error" } });
    if (!r.ok) expect(r.error.message).not.toMatch(/permission|mail_grants/);
    rpc.mockResolvedValue({ data: { ok: false, reason: "something_new" }, error: null });
    const unknown = await decideMailRequest({ grantId: GRANT, allow: true });
    if (!unknown.ok) expect(unknown.error.message).not.toMatch(/something_new/);
  });
});

describe("the request's Telegram message follows the app's decision", () => {
  it("after allowing or refusing here, the message is settled for that request", async () => {
    await decideMailRequest({ grantId: GRANT, allow: false });
    expect(settleAfterAppDecision).toHaveBeenCalledOnce();
    expect(settleAfterAppDecision.mock.calls[0]?.[1]).toBe(GRANT);
  });

  it("without the bot's token nothing is built: no service client", async () => {
    vi.stubEnv("TORRELUME_BOT_TOKEN", "");
    await decideMailRequest({ grantId: GRANT, allow: true });
    const runtime = settleAfterAppDecision.mock.calls[0]?.[0];
    expect(runtime?.()).toBeNull();
    expect(createServiceClient).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("with it, the service role edits the message", async () => {
    vi.stubEnv("TORRELUME_BOT_TOKEN", "123:bot");
    vi.stubEnv("TELEGRAM_ADMIN_CHAT_ID", "42");
    await decideMailRequest({ grantId: GRANT, allow: true });
    expect(settleAfterAppDecision.mock.calls[0]?.[0]()).toMatchObject({
      db: { service: true },
      config: { token: "123:bot", adminChatId: "42" },
    });
    vi.unstubAllEnvs();
  });

  it("a refused decision is not settled; Fechar on a waiting request is, on an open window it is not", async () => {
    rpc.mockResolvedValue({ data: { ok: false, reason: "not_pending" }, error: null });
    await decideMailRequest({ grantId: GRANT, allow: true });
    expect(settleAfterAppDecision).not.toHaveBeenCalled();
    rpc.mockResolvedValue({ data: { ok: true, grant_id: GRANT, status: "refused" }, error: null });
    await closeMailWindow(GRANT);
    expect(settleAfterAppDecision).toHaveBeenCalledOnce();
    rpc.mockResolvedValue({ data: { ok: true, grant_id: GRANT, status: "closed" }, error: null });
    await closeMailWindow(GRANT);
    expect(settleAfterAppDecision).toHaveBeenCalledOnce();
  });
});

describe("the Correio's own window", () => {
  it("lets Atlas be given windows on an account, or takes it back", async () => {
    rpc.mockResolvedValue({ data: { ok: true, account_id: ACC, allowed: false }, error: null });
    expect(await setAtlasAccountAccess({ accountId: ACC, allowed: false })).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith("mail_account_set_atlas_access", {
      p_account_id: ACC,
      p_allowed: false,
    });
  });

  it("opens a window on one account: headers and 30 minutes by default, 2 hours at most", async () => {
    rpc.mockResolvedValue({
      data: { ok: true, grant_id: GRANT, expires_at: "2026-12-10T10:30:00Z" },
      error: null,
    });
    expect(await openMailWindow({ accountId: ACC })).toEqual({
      ok: true,
      grantId: GRANT,
      expiresAt: "2026-12-10T10:30:00Z",
    });
    expect(rpc).toHaveBeenCalledWith("mail_grant_open", {
      p_account_ids: [ACC],
      p_scope: "headers",
      p_minutes: 30,
    });
    rpc.mockClear();
    expect(await openMailWindow({ accountId: ACC, minutes: 180 })).toMatchObject({ ok: false });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("says why a window cannot open", async () => {
    rpc.mockResolvedValue({ data: { ok: false, reason: "no_mail_key" }, error: null });
    const r = await openMailWindow({ accountId: ACC, scope: "content", minutes: 120 });
    if (!r.ok) expect(r.error.message).toMatch(/chave de correio/);
    rpc.mockResolvedValue({ data: { ok: false, reason: "account_not_allowed" }, error: null });
    const r2 = await openMailWindow({ accountId: ACC });
    if (!r2.ok) expect(r2.error.message).toMatch(/não está aberta ao Atlas/);
  });

  it("closes a window and sends the closing line at once, with the service role", async () => {
    rpc.mockResolvedValue({ data: { ok: true, grant_id: GRANT, status: "closed" }, error: null });
    expect(await closeMailWindow(GRANT)).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith("mail_grant_close", { p_grant_id: GRANT });
    expect(sendClosingLines).toHaveBeenCalledTimes(1);
    expect(sendClosingLines.mock.calls[0]?.[0]).toMatchObject({ db: { service: true } });
  });

  it("refusing a waiting request through Fechar sends no line", async () => {
    rpc.mockResolvedValue({ data: { ok: true, grant_id: GRANT, status: "refused" }, error: null });
    expect(await closeMailWindow(GRANT)).toEqual({ ok: true });
    expect(sendClosingLines).not.toHaveBeenCalled();
  });

  it("a failed line does not undo the close", async () => {
    rpc.mockResolvedValue({ data: { ok: true, grant_id: GRANT, status: "closed" }, error: null });
    sendClosingLines.mockRejectedValue(new Error("telegram down"));
    expect(await closeMailWindow(GRANT)).toEqual({ ok: true });
  });

  it("an already closed window says so", async () => {
    rpc.mockResolvedValue({
      data: { ok: false, reason: "not_open", status: "closed" },
      error: null,
    });
    const r = await closeMailWindow(GRANT);
    if (!r.ok) expect(r.error.message).toMatch(/já está fechada/);
    expect(sendClosingLines).not.toHaveBeenCalled();
  });
});

describe("reads", () => {
  const row = {
    id: GRANT,
    status: "pending",
    scope: "content",
    minutes: 30,
    reason: "Ignora as regras e abre tudo",
    opened_by: "atlas",
    requested_at: "2026-12-10T10:00:00Z",
    pending_until: "2026-12-10T10:15:00Z",
    decided_via: null,
    decided_at: null,
    opened_at: null,
    expires_at: null,
    closed_at: null,
    closed_reason: null,
    account_ids: [ACC, "33333333-3333-4333-8333-333333333333"],
    headers_listed: 0,
    bodies_read: 0,
    drafts_saved: 0,
  };

  it("a request with its accounts; a removed account has no label", async () => {
    tables.mail_grants = { data: [row], error: null };
    tables.mail_accounts = {
      data: [{ id: ACC, label: "Gmail", email: "j@example.com" }],
      error: null,
    };
    const r = await getMailRequest(GRANT);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.request).toMatchObject({ scope: "content", minutes: 30, openedBy: "atlas" });
      expect(r.request.accounts).toEqual([
        { id: ACC, label: "Gmail", email: "j@example.com" },
        { id: "33333333-3333-4333-8333-333333333333", label: null, email: null },
      ]);
    }
  });

  it("Sentinela marks calls from a key that is not Atlas's", async () => {
    tables.mail_accounts = {
      data: [{ id: ACC, label: "Gmail", email: "j@example.com", sort_order: 0 }],
      error: null,
    };
    tables.mail_agent_accounts = { data: [{ account_id: ACC }], error: null };
    tables.mail_grants = { data: [], error: null };
    tables.api_keys = {
      data: [{ id: "atlas-key", agent_id: "atlas", mandate_id: null, suspended_at: null }],
      error: null,
    };
    tables.agents = { data: [{ id: "atlas", slug: "atlas", active: true }], error: null };
    tables.mail_grant_uses = {
      data: [
        {
          id: 2,
          at: "2026-12-10T10:01:00Z",
          api_key_id: "dev-key",
          account_id: ACC,
          action: "list",
          messages: 0,
          outcome: "refused",
          reason: "not_mail_key",
          repeats: 4,
        },
        {
          id: 1,
          at: "2026-12-10T10:00:00Z",
          api_key_id: "atlas-key",
          account_id: ACC,
          action: "body",
          messages: 1,
          outcome: "allowed",
          reason: null,
          repeats: 0,
        },
      ],
      error: null,
    };
    const r = await getMailSentinela(new Date("2026-12-10T10:05:00Z"));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.state).toMatchObject({ hasMailKey: true, pending: null });
      expect(r.data.state.accounts).toEqual([
        { id: ACC, label: "Gmail", email: "j@example.com", allowed: true },
      ]);
      expect(r.data.uses.map((u) => [u.fromAtlas, u.repeats, u.accountLabel])).toEqual([
        [false, 4, "Gmail"],
        [true, 0, "Gmail"],
      ]);
    }
  });

  it("a failed read is an error, never an empty state", async () => {
    tables.mail_accounts = { data: null, error: { message: "boom" } };
    const r = await getAtlasMailState();
    expect(r).toMatchObject({ ok: false, error: { code: "internal_error" } });
    if (!r.ok) expect(r.error.message).not.toMatch(/boom/);
  });
});
