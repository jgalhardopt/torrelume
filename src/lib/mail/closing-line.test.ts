/**
 * @vitest-environment node
 *
 * ADR-0026 D6, A3 — the closing line: counts, the owner's account names and times only;
 * one line per ended window the database hands over; nothing claimed without a bot; the cron
 * route's secret and one-run-at-a-time lock.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { closingLine, minutesLabel, statusWords, type MailGrantView } from "./atlas-access";
import { handleMailWindowsCron, sendClosingLines, type ClosingDeps } from "./closing-line";

const OPENED = "2026-12-10T09:12:00Z"; // 09:12 in Lisbon (UTC+0 in December)
const ENDED = "2026-12-10T09:42:00Z";

describe("closingLine", () => {
  const base = {
    accountLabels: ["Gmail"],
    accounts: 1,
    openedAt: OPENED,
    endedAt: ENDED,
    endedHow: "expired",
    headersListed: 12,
    bodiesRead: 3,
    draftsSaved: 0,
  };

  it("says what was read, in counts, with the account's name and the times", () => {
    expect(closingLine(base)).toBe(
      "✉️ O Atlas leu 12 cabeçalhos e 3 mensagens (Gmail, 09:12–09:42).",
    );
  });

  it("singulars, drafts, nothing read, and how it ended", () => {
    expect(
      closingLine({ ...base, headersListed: 1, bodiesRead: 1, draftsSaved: 2, endedHow: "owner" }),
    ).toBe(
      "✉️ O Atlas leu 1 cabeçalho e 1 mensagem e guardou 2 rascunhos (Gmail, 09:12–09:42). Fechada por ti.",
    );
    expect(
      closingLine({ ...base, headersListed: 0, bodiesRead: 0, endedHow: "key_suspended" }),
    ).toBe("✉️ O Atlas não leu nada (Gmail, 09:12–09:42). Fechada por Parar tudo.");
    expect(closingLine({ ...base, headersListed: 0, bodiesRead: 0, draftsSaved: 1 })).toBe(
      "✉️ O Atlas guardou 1 rascunho (Gmail, 09:12–09:42).",
    );
  });

  it("names a removed account without inventing one", () => {
    expect(closingLine({ ...base, accountLabels: ["Gmail"], accounts: 3 })).toContain(
      "(Gmail, 2 contas removidas, 09:12–09:42)",
    );
    expect(closingLine({ ...base, accountLabels: [], accounts: 1 })).toContain("(conta removida, ");
  });
});

describe("words", () => {
  it("minutesLabel", () => {
    expect([15, 30, 60, 90, 120].map(minutesLabel)).toEqual([
      "15 min",
      "30 min",
      "1 h",
      "1 h 30 min",
      "2 h",
    ]);
  });

  it("statusWords: expiry is computed", () => {
    const g = {
      status: "open",
      expiresAt: "2026-12-10T10:00:00Z",
      pendingUntil: "2026-12-10T09:15:00Z",
      closedReason: null,
    } as unknown as MailGrantView;
    expect(statusWords(g, new Date("2026-12-10T09:30:00Z"))).toBe("aberta até às 10:00");
    expect(statusWords(g, new Date("2026-12-10T10:30:00Z"))).toBe("terminou");
    const p = { ...g, status: "pending" } as MailGrantView;
    expect(statusWords(p, new Date("2026-12-10T09:10:00Z"))).toBe("à espera da tua decisão");
    expect(statusWords(p, new Date("2026-12-10T09:20:00Z"))).toBe("expirou sem resposta");
  });
});

/* -------------------------------------------------------------------------- */

const claimed = (overrides: Record<string, unknown> = {}) => ({
  grant_id: "g1",
  scope: "content",
  opened_by: "atlas",
  opened_at: OPENED,
  ended_at: ENDED,
  ended_how: "expired",
  headers_listed: 12,
  bodies_read: 3,
  drafts_saved: 0,
  account_labels: ["Gmail"],
  accounts: 1,
  send: true,
  ...overrides,
});

function deps(rows: unknown, opts: { ok?: boolean; token?: string | undefined } = {}) {
  const rpc = vi.fn(async () => ({ data: rows, error: null }));
  const fetch = vi.fn(
    async () =>
      new Response(JSON.stringify({ ok: opts.ok ?? true, result: { message_id: 1 } }), {
        status: opts.ok === false ? 400 : 200,
      }),
  );
  const d: ClosingDeps = {
    db: { rpc } as unknown as ClosingDeps["db"],
    telegram: {
      botToken: "token" in opts ? opts.token : "123456:abc",
      chatId: "42",
      fetch: fetch as unknown as typeof globalThis.fetch,
    },
  };
  return { d, rpc, fetch };
}

describe("sendClosingLines", () => {
  it("sends one line per ended window, counts only, from Atlas's bot to Alex", async () => {
    const { d, rpc, fetch } = deps([claimed(), claimed({ grant_id: "g2", send: false })]);
    expect(await sendClosingLines(d)).toEqual({ claimed: 2, sent: 1, skipped: 1, failed: 0 });
    expect(rpc).toHaveBeenCalledWith("mail_grant_closing_claim", { p_limit: 20 });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.telegram.org/bot123456:abc/sendMessage");
    const body = JSON.parse(String(init.body)) as { chat_id: string; text: string };
    expect(body.chat_id).toBe("42");
    expect(body.text).toBe("✉️ O Atlas leu 12 cabeçalhos e 3 mensagens (Gmail, 09:12–09:42).");
  });

  it("never puts anything but the counts, the names and the times in the line", async () => {
    // Even if the answer carried more, the line is built from the counted fields only.
    const { d, fetch } = deps([
      claimed({
        subject: "Contrato confidencial",
        from: "contabilista@example.com",
        reason: "lê tudo",
      }),
    ]);
    await sendClosingLines(d);
    const text = (
      JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as {
        text: string;
      }
    ).text;
    expect(text).not.toMatch(/Contrato|contabilista|@|lê tudo/);
  });

  it("claims nothing without a bot token or a chat id", async () => {
    const { d, rpc } = deps([claimed()], { token: undefined });
    expect(await sendClosingLines(d)).toMatchObject({ claimed: 0, notConfigured: true });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("counts a refused line as failed (at most once: it is not retried)", async () => {
    const { d } = deps([claimed()], { ok: false });
    expect(await sendClosingLines(d)).toEqual({ claimed: 1, sent: 0, skipped: 0, failed: 1 });
  });

  it("an unreadable answer sends nothing", async () => {
    const { d, fetch } = deps([{ grant_id: "g1" }]);
    expect(await sendClosingLines(d)).toEqual({ claimed: 0, sent: 0, skipped: 0, failed: 0 });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("POST /api/cron/mail-windows", () => {
  const request = (secret?: string) =>
    new Request("http://x/api/cron/mail-windows", {
      method: "POST",
      headers: secret === undefined ? {} : { "X-Cron-Secret": secret },
    });

  let built: ReturnType<typeof deps>;
  beforeEach(() => {
    built = deps([claimed()]);
  });

  it("runs with the right secret and answers counts", async () => {
    const out = await handleMailWindowsCron(
      { cronSecret: "s3cret", deps: () => built.d },
      request("s3cret"),
    );
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ claimed: 1, sent: 1, skipped: 0, failed: 0 });
    expect(out.log).toMatchObject({ route: "cron.mail-windows", status: 200, sent: 1 });
  });

  it("refuses a wrong or missing secret, and a server without one, before building anything", async () => {
    const make = vi.fn(() => built.d);
    expect(
      (await handleMailWindowsCron({ cronSecret: "s3cret", deps: make }, request("nope"))).status,
    ).toBe(401);
    expect(
      (await handleMailWindowsCron({ cronSecret: "s3cret", deps: make }, request())).status,
    ).toBe(401);
    expect(
      (await handleMailWindowsCron({ cronSecret: undefined, deps: make }, request("x"))).status,
    ).toBe(500);
    expect(make).not.toHaveBeenCalled();
  });

  it("one run at a time", async () => {
    const out = await handleMailWindowsCron(
      { cronSecret: "s", deps: () => built.d, lock: { running: true } },
      request("s"),
    );
    expect(out).toMatchObject({ status: 200, log: { busy: true } });
    expect(built.rpc).not.toHaveBeenCalled();
  });

  it("a failed claim is a bare 500", async () => {
    built.rpc.mockResolvedValue({ data: null, error: { message: "db text" } } as never);
    const out = await handleMailWindowsCron({ cronSecret: "s", deps: () => built.d }, request("s"));
    expect(out.status).toBe(500);
    expect(JSON.stringify(out.body)).not.toMatch(/db text/);
  });
});
