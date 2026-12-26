/**
 * @vitest-environment node
 *
 * ADR-0026 D10, A6 — torrelume's own bot: the message when Atlas asks, a tap (the owner's
 * Telegram user only, the nonce decided by the database), the message edited to the outcome, and
 * the edit after a decision in the app. The database answers here stand in for
 * `mail_grant_bot_issue` / `mail_grant_bot_decide`, whose SQL pgTAP 119-torrelume-bot covers.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TelegramCallbackQuery } from "./api";
import { ACCOUNT, botDb, grantRow, telegramStub, type Row } from "./__fixtures__/bot-db";
import {
  torrelumeBotConfig,
  handleCallbackQuery,
  handleMessage,
  notifyMailRequest,
  notifyMailRequestSafely,
  settleAfterAppDecision,
  settleMailMessages,
  type BotRuntime,
} from "./mail";

const OWNER = 4242;
const GRANT = "11111111-1111-4111-8111-111111111111";
const NONCE = "N".repeat(43);
const CONFIG = { token: "123:bot", adminChatId: String(OWNER), siteUrl: "https://control.test" };
const NOW = new Date("2026-12-10T10:12:00Z");

function runtime(db: ReturnType<typeof botDb>, tg = telegramStub(), nonces?: string[]) {
  let i = 0;
  const rt: BotRuntime = {
    db: db.db,
    config: CONFIG,
    fetch: tg.fetch,
    now: () => NOW,
    ...(nonces ? { nonce: () => nonces[i++]! } : {}),
  };
  return { rt, tg, db };
}

const tap = (overrides: Partial<TelegramCallbackQuery> = {}): TelegramCallbackQuery => ({
  id: "cbq-1",
  from: { id: OWNER },
  data: `m1:${NONCE}`,
  message: { message_id: 777, chat: { id: OWNER } },
  ...overrides,
});

/** The database after a tap: the decide function's answer, and the request row as it now stands. */
function afterDecide(answer: Row, grant: Row) {
  return botDb({
    grants: [grant],
    accounts: [ACCOUNT],
    messages: [{ grant_id: GRANT, chat_id: OWNER, message_id: 777, settled_at: null }],
    rpc: (fn) => {
      expect(fn).toBe("mail_grant_bot_decide");
      return { data: answer, error: null };
    },
  });
}

const OPENED = {
  status: "open",
  decided_via: "telegram_torrelume",
  decided_at: "2026-12-10T10:12:00Z",
  opened_at: "2026-12-10T10:12:00Z",
  expires_at: "2026-12-10T10:42:00Z",
};

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("torrelumeBotConfig", () => {
  it("nothing without the bot's token or Alex's chat id", () => {
    expect(torrelumeBotConfig({})).toBeNull();
    expect(torrelumeBotConfig({ TORRELUME_BOT_TOKEN: "x" })).toBeNull();
    expect(
      torrelumeBotConfig({ TELEGRAM_ADMIN_CHAT_ID: "1", TELEGRAM_BOT_TOKEN: "atlas" }),
    ).toBeNull();
    expect(
      torrelumeBotConfig({
        TORRELUME_BOT_TOKEN: " t ",
        TELEGRAM_ADMIN_CHAT_ID: "42",
        NEXT_PUBLIC_SITE_URL: "https://c.test/",
      }),
    ).toEqual({ token: "t", adminChatId: "42", siteUrl: "https://c.test" });
  });

  it("without it, Atlas's request sends nothing and nothing is read", async () => {
    const runtimeFactory = vi.fn(() => null);
    await notifyMailRequestSafely(runtimeFactory, GRANT);
    expect(runtimeFactory).toHaveBeenCalledOnce();
  });
});

/* ------------------------------------------------------------------ the request message ----- */

describe("notifyMailRequest", () => {
  it("stores the buttons' nonces, sends one message with them, keeps its id", async () => {
    const db = botDb({ grants: [grantRow()], accounts: [ACCOUNT] });
    const { rt, tg } = runtime(db, telegramStub(), [
      "a".repeat(43),
      "b".repeat(43),
      "c".repeat(43),
    ]);

    expect(await notifyMailRequest(rt, GRANT)).toBe("sent");

    expect(db.rpc).toHaveBeenCalledWith("mail_grant_bot_issue", {
      p_grant_id: GRANT,
      p_buttons: [
        { nonce: "a".repeat(43), decision: "allow", minutes: 30 },
        { nonce: "b".repeat(43), decision: "allow", minutes: 120 },
        { nonce: "c".repeat(43), decision: "refuse" },
      ],
    });
    expect(tg.calls).toHaveLength(1);
    const { method, body } = tg.calls[0]!;
    expect(method).toBe("sendMessage");
    expect(body.chat_id).toBe(String(OWNER));
    expect(body.parse_mode).toBe("HTML");
    expect(body.reply_markup).toEqual({
      inline_keyboard: [
        [
          { text: "Permitir cabeçalhos 30 min", callback_data: `m1:${"a".repeat(43)}` },
          { text: "Permitir cabeçalhos 2 h", callback_data: `m1:${"b".repeat(43)}` },
        ],
        [{ text: "Recusar", callback_data: `m1:${"c".repeat(43)}` }],
      ],
    });
    expect(String(body.text)).toContain("Motivo do Atlas (não verificado):");
    expect(String(body.text)).toContain(`https://control.test/approvals/mail/${GRANT}`);
    expect(db.tables.torrelume_bot_messages).toEqual([
      { grant_id: GRANT, chat_id: OWNER, message_id: 777 },
    ]);
  });

  it("real nonces are 43 base64url characters, all different", async () => {
    const db = botDb({ grants: [grantRow({ scope: "content" })], accounts: [ACCOUNT] });
    const { rt } = runtime(db);
    await notifyMailRequest(rt, GRANT);
    const buttons = (db.rpc.mock.calls[0]![1] as { p_buttons: { nonce: string }[] }).p_buttons;
    expect(buttons).toHaveLength(3);
    for (const b of buttons) expect(b.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(new Set(buttons.map((b) => b.nonce)).size).toBe(3);
  });

  it("a request that is no longer waiting, or Alex's own window, gets no message", async () => {
    for (const grant of [grantRow({ status: "open" }), grantRow({ opened_by: "owner" })]) {
      const db = botDb({ grants: [grant], accounts: [ACCOUNT] });
      const { rt, tg } = runtime(db);
      expect(await notifyMailRequest(rt, GRANT)).toBe("not_pending");
      expect(db.rpc).not.toHaveBeenCalled();
      expect(tg.calls).toHaveLength(0);
    }
  });

  it("the database refusing the buttons (issued already) sends nothing", async () => {
    const db = botDb({
      grants: [grantRow()],
      accounts: [ACCOUNT],
      rpc: () => ({ data: { ok: false, reason: "already_issued" }, error: null }),
    });
    const { rt, tg } = runtime(db);
    expect(await notifyMailRequest(rt, GRANT)).toBe("issue_refused");
    expect(tg.calls).toHaveLength(0);
  });

  it("Telegram failing: no message row, the request untouched", async () => {
    const db = botDb({ grants: [grantRow()], accounts: [ACCOUNT] });
    const { rt } = runtime(
      db,
      telegramStub(() => ({
        ok: false,
        description: "Forbidden: bot can't initiate conversation with a user",
      })),
    );
    expect(await notifyMailRequest(rt, GRANT)).toBe("telegram_failed");
    expect(db.tables.torrelume_bot_messages).toHaveLength(0);
    expect(db.tables.mail_grants[0]!.status).toBe("pending");
  });

  it("the safe hook never throws, whatever breaks", async () => {
    const db = botDb({ grants: [grantRow()], failing: [{ table: "mail_grants", op: "select" }] });
    const { rt } = runtime(db);
    await expect(notifyMailRequestSafely(() => rt, GRANT)).resolves.toBeUndefined();
  });
});

/* ------------------------------------------------------------------ a tap ------------------- */

describe("handleCallbackQuery", () => {
  it("success: allows, answers the tap, edits the message to the outcome without buttons", async () => {
    const db = afterDecide(
      { ok: true, status: "open", grant_id: GRANT, decision: "allow" },
      grantRow(OPENED),
    );
    const { rt, tg } = runtime(db);

    expect(await handleCallbackQuery(rt, tap())).toBe("allowed");

    expect(db.rpc).toHaveBeenCalledWith("mail_grant_bot_decide", { p_nonce: NONCE });
    expect(tg.calls.map((c) => c.method)).toEqual(["answerCallbackQuery", "editMessageText"]);
    expect(tg.calls[0]!.body).toEqual({ callback_query_id: "cbq-1", text: "Permitido." });
    const edit = tg.calls[1]!.body;
    expect(edit).toMatchObject({
      chat_id: OWNER,
      message_id: 777,
      reply_markup: { inline_keyboard: [] },
    });
    expect(String(edit.text)).toContain(
      "✅ Permitido: só cabeçalhos, 30 min, às 10:12 (até 10:42).",
    );
    expect(db.tables.torrelume_bot_messages[0]!.settled_at).toBe(NOW.toISOString());
  });

  it("Recusar: refused, edited to Recusado", async () => {
    const db = afterDecide(
      { ok: true, status: "refused", grant_id: GRANT, decision: "refuse" },
      grantRow({
        status: "refused",
        decided_via: "telegram_torrelume",
        decided_at: "2026-12-10T10:12:00Z",
        closed_at: "2026-12-10T10:12:00Z",
        closed_reason: "refused",
      }),
    );
    const { rt, tg } = runtime(db);
    expect(await handleCallbackQuery(rt, tap())).toBe("refused");
    expect(String(tg.calls[1]!.body.text)).toContain("❌ Recusado às 10:12.");
  });

  it("wrong from.id: refused before the database, nothing edited", async () => {
    const db = afterDecide({ ok: true, status: "open", grant_id: GRANT }, grantRow());
    const { rt, tg } = runtime(db);
    expect(await handleCallbackQuery(rt, tap({ from: { id: 999 } }))).toBe("forbidden");
    expect(db.rpc).not.toHaveBeenCalled();
    expect(tg.calls).toEqual([
      {
        method: "answerCallbackQuery",
        body: { callback_query_id: "cbq-1", text: "Não autorizado." },
      },
    ]);
  });

  it("Alex's id but in another chat (a forwarded copy): refused the same way", async () => {
    const db = afterDecide({ ok: true }, grantRow());
    const { rt } = runtime(db);
    expect(
      await handleCallbackQuery(rt, tap({ message: { message_id: 5, chat: { id: -100123 } } })),
    ).toBe("forbidden");
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("not one of torrelume's buttons: invalid, no database call", async () => {
    const db = afterDecide({ ok: true }, grantRow());
    const { rt, tg } = runtime(db);
    expect(await handleCallbackQuery(rt, tap({ data: "approve:all" }))).toBe("invalid");
    expect(db.rpc).not.toHaveBeenCalled();
    expect(tg.calls[0]!.body.text).toBe("Botão inválido.");
  });

  it("a reused nonce: Já estava decidido, and the message shows the outcome", async () => {
    const db = afterDecide({ ok: false, reason: "nonce_used", grant_id: GRANT }, grantRow(OPENED));
    const { rt, tg } = runtime(db);
    expect(await handleCallbackQuery(rt, tap())).toBe("nonce_used");
    expect(tg.calls[0]!.body.text).toBe("Já estava decidido.");
    expect(String(tg.calls[1]!.body.text)).toContain("✅ Permitido");
  });

  it("an expired nonce: O pedido expirou, edited to Expirou sem resposta", async () => {
    const db = afterDecide(
      { ok: false, reason: "nonce_expired", grant_id: GRANT },
      grantRow({ pending_until: "2026-12-10T10:10:00Z" }),
    );
    const { rt, tg } = runtime(db);
    expect(await handleCallbackQuery(rt, tap())).toBe("nonce_expired");
    expect(tg.calls[0]!.body.text).toBe("O pedido expirou.");
    expect(String(tg.calls[1]!.body.text)).toContain("⌛ Expirou sem resposta.");
  });

  it("a content tap on a headers request (and the reverse): refused, the request still waits", async () => {
    for (const scope of ["headers", "content"]) {
      const db = afterDecide(
        { ok: false, reason: "scope_mismatch", grant_id: GRANT },
        grantRow({ scope }),
      );
      const { rt, tg } = runtime(db);
      expect(await handleCallbackQuery(rt, tap())).toBe("scope_mismatch");
      expect(tg.calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
      expect(tg.calls[0]!.body.text).toMatch(/não corresponde/);
      expect(db.tables.torrelume_bot_messages[0]!.settled_at).toBeNull();
    }
  });

  it("already decided in the app: Já decidido na app", async () => {
    const db = afterDecide(
      { ok: false, reason: "not_pending", status: "open", grant_id: GRANT },
      grantRow({ ...OPENED, decided_via: "web", minutes: 60, expires_at: "2026-12-10T11:12:00Z" }),
    );
    const { rt, tg } = runtime(db);
    expect(await handleCallbackQuery(rt, tap())).toBe("not_pending");
    expect(tg.calls[0]!.body.text).toBe("Já estava decidido.");
    expect(String(tg.calls[1]!.body.text)).toContain(
      "✅ Já decidido na app: permitido, só cabeçalhos, 1 h, às 10:12 (até 11:12).",
    );
  });

  it("an unknown nonce: Botão inválido, nothing edited", async () => {
    const db = afterDecide({ ok: false, reason: "unknown_nonce", grant_id: null }, grantRow());
    const { rt, tg } = runtime(db);
    expect(await handleCallbackQuery(rt, tap())).toBe("unknown_nonce");
    expect(tg.calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
  });

  it("Telegram's 'message is not modified' (a second edit) is fine", async () => {
    const db = afterDecide({ ok: false, reason: "nonce_used", grant_id: GRANT }, grantRow(OPENED));
    const { rt } = runtime(
      db,
      telegramStub((method) =>
        method === "editMessageText"
          ? { ok: false, description: "Bad Request: message is not modified" }
          : { ok: true, result: true },
      ),
    );
    await handleCallbackQuery(rt, tap());
    expect(db.tables.torrelume_bot_messages[0]!.settled_at).toBe(NOW.toISOString());
  });

  it("the database unreachable: throws (the poller keeps the update for the next run)", async () => {
    const db = botDb({
      grants: [grantRow()],
      rpc: () => ({ data: null, error: { message: "connection refused" } }),
    });
    const { rt, tg } = runtime(db);
    await expect(handleCallbackQuery(rt, tap())).rejects.toThrow();
    expect(tg.calls).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ the message follows ------ */

describe("settleMailMessages", () => {
  it("edits a message whose request was decided in the app, once; leaves a waiting one", async () => {
    const OTHER = "22222222-2222-4222-8222-222222222222";
    const db = botDb({
      grants: [
        grantRow({ ...OPENED, decided_via: "web" }),
        grantRow({ id: OTHER, pending_until: "2026-12-10T10:20:00Z" }),
      ],
      accounts: [ACCOUNT],
      messages: [
        { grant_id: GRANT, chat_id: OWNER, message_id: 777, settled_at: null },
        { grant_id: OTHER, chat_id: OWNER, message_id: 778, settled_at: null },
      ],
    });
    const { rt, tg } = runtime(db);
    expect(await settleMailMessages(rt)).toEqual({ settled: 1, failed: 0 });
    expect(tg.calls).toHaveLength(1);
    expect(tg.calls[0]!.body).toMatchObject({ message_id: 777 });
    expect(String(tg.calls[0]!.body.text)).toContain("Já decidido na app");
    // Settled: the next sweep finds nothing to do.
    expect(await settleMailMessages(rt)).toEqual({ settled: 0, failed: 0 });
    expect(tg.calls).toHaveLength(1);
  });

  it("a request that lapsed is edited to Expirou sem resposta", async () => {
    const db = botDb({
      grants: [grantRow({ pending_until: "2026-12-10T10:05:00Z" })],
      accounts: [ACCOUNT],
      messages: [{ grant_id: GRANT, chat_id: OWNER, message_id: 777, settled_at: null }],
    });
    const { rt, tg } = runtime(db);
    await settleMailMessages(rt);
    expect(String(tg.calls[0]!.body.text)).toContain("⌛ Expirou sem resposta.");
  });

  it("a failed edit stays unsettled for the next sweep", async () => {
    const db = botDb({
      grants: [grantRow({ ...OPENED, decided_via: "web" })],
      accounts: [ACCOUNT],
      messages: [{ grant_id: GRANT, chat_id: OWNER, message_id: 777, settled_at: null }],
    });
    const { rt } = runtime(
      db,
      telegramStub(() => ({ ok: false, description: "Too Many Requests" })),
    );
    expect(await settleMailMessages(rt)).toEqual({ settled: 0, failed: 1 });
    expect(db.tables.torrelume_bot_messages[0]!.settled_at).toBeNull();
  });

  it("after the app's decision: one request only, never throws", async () => {
    const db = botDb({
      grants: [grantRow({ ...OPENED, decided_via: "web" })],
      accounts: [ACCOUNT],
      messages: [{ grant_id: GRANT, chat_id: OWNER, message_id: 777, settled_at: null }],
    });
    const { rt, tg } = runtime(db);
    await settleAfterAppDecision(() => rt, GRANT);
    expect(tg.calls).toHaveLength(1);
    await expect(
      settleAfterAppDecision(() => {
        throw new Error("no env");
      }, GRANT),
    ).resolves.toBeUndefined();
    await expect(settleAfterAppDecision(() => null, GRANT)).resolves.toBeUndefined();
  });
});

describe("handleMessage", () => {
  it("/start from Alex gets one line; anyone else, or any other text, nothing", async () => {
    const db = botDb();
    const { rt, tg } = runtime(db);
    expect(
      await handleMessage(rt, {
        message_id: 1,
        chat: { id: OWNER },
        from: { id: OWNER },
        text: "/start",
      }),
    ).toBe("start");
    expect(tg.calls[0]!.method).toBe("sendMessage");
    expect(String(tg.calls[0]!.body.text)).toMatch(/bot do Torrelume/);
    expect(
      await handleMessage(rt, { message_id: 2, chat: { id: 7 }, from: { id: 7 }, text: "/start" }),
    ).toBe("ignored");
    expect(
      await handleMessage(rt, {
        message_id: 3,
        chat: { id: OWNER },
        from: { id: OWNER },
        text: "olá",
      }),
    ).toBe("ignored");
    expect(tg.calls).toHaveLength(1);
  });
});
