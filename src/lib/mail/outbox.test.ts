import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./accounts", () => ({ loadMailCredentials: vi.fn() }));

const {
  checkSendAt,
  claimRow,
  failureText,
  handleMailOutboxCron,
  runnerWarning,
  LATE_REASON,
  restampDate,
  runOutbox,
  scheduleMessage,
  STUCK_REASON,
  toDraftRaw,
} = await import("./outbox");
import { fakeDb, type Row } from "./__fixtures__/outbox-db";
import { MailError } from "./errors";
import type { MailCredentials } from "./types";

const ACCOUNT = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "alex@example.com",
  label: "Studio",
  appendSent: true,
} as unknown as MailCredentials;

const NOW = new Date("2026-12-11T09:00:30Z");
const RAW = Buffer.from(
  "Date: Fri, 11 Dec 2026 09:00:00 +0000\r\nSubject: Olá\r\nMessage-ID: <a@b>\r\n\r\nDate: body line stays\r\n",
);

function row(over: Partial<Row> = {}): Row {
  return {
    id: "r1",
    account_id: ACCOUNT.id,
    status: "queued",
    send_at: "2026-12-11T09:00:00.000Z",
    to_addrs: ["clara@example.com"],
    cc_addrs: [],
    bcc_addrs: ["oculto@example.com"],
    envelope_to: ["clara@example.com", "oculto@example.com"],
    subject: "Olá",
    message_id: "<a@b>",
    storage_path: `${ACCOUNT.id}/r1.eml`,
    claimed_at: null,
    ...over,
  };
}

function deps(db: never, extra: Record<string, unknown> = {}) {
  const telegram = vi.fn(async () => new Response(JSON.stringify({ ok: true, result: {} })));
  const send = vi.fn(async (_a: MailCredentials, built: { raw: Buffer; messageId: string }) => ({
    messageId: built.messageId,
    accepted: ["clara@example.com"],
    rejected: [],
    appended: true,
    appendError: null,
  }));
  return {
    telegram,
    send,
    deps: {
      db,
      now: () => NOW,
      credentials: async () => ACCOUNT,
      send,
      telegram: { botToken: "t", chatId: "1", fetch: telegram as never },
      ...extra,
    },
  };
}

describe("checkSendAt", () => {
  it("wants a time in the future, at most a year away", () => {
    expect(checkSendAt(new Date(NOW.getTime() + 60_000), NOW)).toBeNull();
    expect(checkSendAt(new Date(NOW.getTime() - 1), NOW)).toMatch(/já passou/);
    expect(checkSendAt(new Date(NOW.getTime() + 400 * 86_400_000), NOW)).toMatch(/um ano/);
    expect(checkSendAt(new Date("x"), NOW)).toMatch(/inválida/);
  });
});

describe("restampDate", () => {
  it("replaces only the message's own Date header", () => {
    const out = restampDate(RAW, new Date("2026-12-10T18:00:00Z")).toString();
    expect(out).toContain("Date: Thu, 10 Dec 2026 18:00:00 +0000\r\nSubject: Olá");
    expect(out).toContain("\r\n\r\nDate: body line stays");
    expect(out.match(/^Date:/gm)).toHaveLength(2);
  });

  it("adds one when there is none and leaves non-ASCII bytes alone", () => {
    const raw = Buffer.concat([Buffer.from("Subject: x\r\n\r\n"), Buffer.from([0xc3, 0xa9, 0xff])]);
    const out = restampDate(raw, new Date("2026-12-10T18:00:00Z"));
    expect(out.toString("latin1").startsWith("Date: Thu, 10 Dec 2026")).toBe(true);
    expect(out.subarray(out.length - 3)).toEqual(Buffer.from([0xc3, 0xa9, 0xff]));
  });
});

describe("toDraftRaw", () => {
  it("marks it as a torrelume draft and puts the Bcc back", () => {
    const out = toDraftRaw(RAW, ["oculto@example.com", "bad\r\nX: y"]).toString();
    expect(out.startsWith("X-Torrelume-Draft: 1\r\nBcc: oculto@example.com\r\nDate:")).toBe(true);
    expect(out).not.toContain("X: y");
  });
});

describe("scheduleMessage", () => {
  const input = {
    accountId: ACCOUNT.id,
    to: ["clara@example.com"],
    bcc: ["oculto@example.com"],
    subject: "Olá",
    text: "Bom dia",
  };

  it("stores the .eml dated send_at, then the row with the whole envelope", async () => {
    const rows: Row[] = [];
    const { db, files } = fakeDb(rows);
    const at = new Date("2026-12-12T09:00:00Z");
    const r = await scheduleMessage(db, ACCOUNT, input, at);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: r.id,
      send_at: at.toISOString(),
      bcc_addrs: ["oculto@example.com"],
      envelope_to: ["clara@example.com", "oculto@example.com"],
      storage_path: `${ACCOUNT.id}/${r.id}.eml`,
    });
    const raw = files.get(`${ACCOUNT.id}/${r.id}.eml`)!.toString();
    expect(raw).toContain("Date: Sat, 12 Dec 2026 09:00:00 +0000");
    expect(raw).not.toMatch(/^Bcc:/im);
  });

  it("removes the file when the row cannot be written", async () => {
    const { db, files, removed } = fakeDb([], { failInsert: true });
    await expect(
      scheduleMessage(db, ACCOUNT, input, new Date("2026-12-12T09:00:00Z")),
    ).rejects.toBeInstanceOf(MailError);
    expect(files.size).toBe(0);
    expect(removed).toHaveLength(1);
  });
});

describe("claimRow", () => {
  it("takes a row once", async () => {
    const rows = [row()];
    const { db } = fakeDb(rows);
    const first = await claimRow(db, "r1", NOW, { from: ["queued"], dueOnly: true });
    const second = await claimRow(db, "r1", NOW, { from: ["queued"], dueOnly: true });
    expect(first?.status).toBe("sending");
    expect(second).toBeNull();
  });

  it("does not take a row before its time", async () => {
    const { db } = fakeDb([row({ send_at: "2026-12-11T10:00:00.000Z" })]);
    expect(await claimRow(db, "r1", NOW, { from: ["queued"], dueOnly: true })).toBeNull();
  });
});

describe("runOutbox", () => {
  it("sends a due message to the stored envelope, dated now, then marks it and drops the file", async () => {
    const rows = [row()];
    const fake = fakeDb(rows);
    fake.files.set(rows[0]!.storage_path as string, RAW);
    const { deps: d, send, telegram } = deps(fake.db);
    expect(await runOutbox(d)).toEqual({ due: 1, sent: 1, failed: 0, late: 0, stuck: 0 });
    const [, built] = send.mock.calls[0]! as unknown as [
      unknown,
      { raw: Buffer; envelope: { from: string; to: string[] } },
    ];
    expect(built.envelope).toEqual({
      from: "alex@example.com",
      to: ["clara@example.com", "oculto@example.com"],
    });
    expect(built.raw.toString()).toContain("Date: Fri, 11 Dec 2026 09:00:30 +0000");
    expect(rows[0]).toMatchObject({ status: "sent", storage_path: null });
    expect(fake.files.size).toBe(0);
    expect(telegram).not.toHaveBeenCalled();
  });

  it("sent with refused recipients or no copy in Sent: Alex is told on Telegram", async () => {
    const rows = [row()];
    const fake = fakeDb(rows);
    fake.files.set(rows[0]!.storage_path as string, RAW);
    const { deps: d, telegram } = deps(fake.db, {
      send: vi.fn(async () => ({
        messageId: "<a@b>",
        accepted: ["clara@example.com"],
        rejected: ["oculto@example.com"],
        appended: false,
        appendError: "Esta conta não tem pasta de enviados.",
      })),
    });
    expect(await runOutbox(d)).toMatchObject({ sent: 1, failed: 0 });
    expect(rows[0]).toMatchObject({ status: "sent" });
    expect(telegram).toHaveBeenCalledTimes(1);
    const body = JSON.parse(
      String((telegram.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    expect(body.text).toContain("foi enviada. O servidor recusou: oculto@example.com.");
    expect(body.text).toContain("Sem cópia em Enviados");
  });

  it("a second run sends nothing more", async () => {
    const rows = [row()];
    const fake = fakeDb(rows);
    fake.files.set(rows[0]!.storage_path as string, RAW);
    const { deps: d, send } = deps(fake.db);
    await runOutbox(d);
    expect(await runOutbox(d)).toEqual({ due: 0, sent: 0, failed: 0, late: 0, stuck: 0 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("an SMTP refusal holds the message with its reason and tells Alex", async () => {
    const rows = [row()];
    const fake = fakeDb(rows);
    fake.files.set(rows[0]!.storage_path as string, RAW);
    const { deps: d, telegram } = deps(fake.db, {
      send: vi.fn(async () => {
        throw new MailError("auth_failed", "O servidor recusou o utilizador ou a palavra-passe.");
      }),
    });
    expect(await runOutbox(d)).toMatchObject({ due: 1, sent: 0, failed: 1 });
    expect(rows[0]).toMatchObject({ status: "failed", storage_path: `${ACCOUNT.id}/r1.eml` });
    expect(String(rows[0]!.reason)).toMatch(/recusou/);
    expect(fake.files.size).toBe(1);
    expect(telegram).toHaveBeenCalledTimes(1);
  });

  it("over 24 h late: held as atrasada, not sent, Alex told", async () => {
    const rows = [row({ send_at: "2026-12-10T08:59:00.000Z" })];
    const fake = fakeDb(rows);
    const { deps: d, send, telegram } = deps(fake.db);
    expect(await runOutbox(d)).toMatchObject({ late: 1, due: 0 });
    expect(rows[0]).toMatchObject({ status: "failed", reason: LATE_REASON });
    expect(send).not.toHaveBeenCalled();
    expect(telegram).toHaveBeenCalledTimes(1);
  });

  it("up to 24 h late still goes", async () => {
    const rows = [row({ send_at: "2026-12-10T09:01:00.000Z" })];
    const fake = fakeDb(rows);
    fake.files.set(rows[0]!.storage_path as string, RAW);
    const { deps: d } = deps(fake.db);
    expect(await runOutbox(d)).toMatchObject({ sent: 1, late: 0 });
  });

  it("a send interrupted over 10 min ago is held, never sent again by itself", async () => {
    const rows = [row({ status: "sending", claimed_at: "2026-12-11T08:40:00.000Z" })];
    const fake = fakeDb(rows);
    const { deps: d, send, telegram } = deps(fake.db);
    expect(await runOutbox(d)).toMatchObject({ stuck: 1, due: 0 });
    expect(rows[0]).toMatchObject({ status: "failed", reason: STUCK_REASON });
    expect(send).not.toHaveBeenCalled();
    expect(telegram).toHaveBeenCalledTimes(1);
  });

  it("a Telegram failure changes nothing", async () => {
    const rows = [row({ send_at: "2026-12-09T08:00:00.000Z" })];
    const fake = fakeDb(rows);
    const { deps: d } = deps(fake.db, {
      telegram: { botToken: undefined, chatId: "1" },
    });
    expect(await runOutbox(d)).toMatchObject({ late: 1 });
    expect(rows[0]!.status).toBe("failed");
  });
});

describe("failureText", () => {
  it("names the subject, the first recipient and the Lisbon time", () => {
    expect(
      failureText(
        { ...row(), to_addrs: ["clara@example.com", "tomas@example.com"] } as never,
        "Motivo.",
      ),
    ).toBe(
      "✉️ Correio: a mensagem agendada «Olá» para clara@example.com e mais 1 (11/12 às 09:00) não foi enviada. Motivo. Em Correio › Agendados: enviar agora ou cancelar.",
    );
  });
});

describe("runnerWarning", () => {
  it("says nothing while the job runs, else why the message would wait", () => {
    expect(runnerWarning({ running: true })).toBeNull();
    const off = (reason: "no_secret" | "never" | "stopped", lastRunAt: string | null = null) =>
      runnerWarning({ running: false, reason, lastRunAt });
    expect(off("no_secret")).toContain("falta a CRON_SECRET");
    expect(off("never")).toContain("nunca correu");
    expect(off("stopped", "2026-07-10T09:05:00.000Z")).toContain(
      "pela última vez a 10/07 às 10:05",
    );
  });
});

describe("handleMailOutboxCron", () => {
  const request = (secret?: string) =>
    new Request("http://x/api/cron/mail-outbox", {
      method: "POST",
      headers: secret ? { "X-Cron-Secret": secret } : {},
    });

  it("refuses a missing or wrong secret and builds nothing", async () => {
    const build = vi.fn();
    expect((await handleMailOutboxCron({ cronSecret: "s", deps: build }, request())).status).toBe(
      401,
    );
    expect(
      (await handleMailOutboxCron({ cronSecret: "s", deps: build }, request("nope"))).status,
    ).toBe(401);
    expect(
      (await handleMailOutboxCron({ cronSecret: undefined, deps: build }, request("s"))).status,
    ).toBe(500);
    expect(build).not.toHaveBeenCalled();
  });

  it("answers zeros while another run is going", async () => {
    const row = {
      id: "r1",
      account_id: ACCOUNT.id,
      status: "queued",
      send_at: "2020-01-01T00:00:00.000Z",
    };
    const fake = fakeDb([row]);
    const out = await handleMailOutboxCron(
      { cronSecret: "s", deps: () => deps(fake.db).deps as never, lock: { running: true } },
      request("s"),
    );
    expect(out).toMatchObject({ status: 200, log: { busy: true, due: 0, late: 0 } });
    expect(row.status).toBe("queued");
    // It is still a sign of life: something calls the route.
    expect(fake.beats.has("mail-outbox")).toBe(true);
  });

  it("leaves a heartbeat on every authenticated run, and none without the secret", async () => {
    const fake = fakeDb([]);
    const input = {
      cronSecret: "s",
      deps: () => deps(fake.db).deps as never,
      lock: { running: false },
    };
    await handleMailOutboxCron(input, request("nope"));
    expect(fake.beats.size).toBe(0);
    await handleMailOutboxCron(input, request("s"));
    expect([...fake.beats.keys()]).toEqual(["mail-outbox"]);
  });

  it("answers 500 when its clients cannot be built", async () => {
    const out = await handleMailOutboxCron(
      {
        cronSecret: "s",
        deps: () => {
          throw new Error("no service key");
        },
      },
      request("s"),
    );
    expect(out).toMatchObject({ status: 500, log: { error: "run_failed" } });
  });

  it("runs and logs counts only", async () => {
    const fake = fakeDb([]);
    const out = await handleMailOutboxCron(
      { cronSecret: "s", deps: () => deps(fake.db).deps as never, lock: { running: false } },
      request("s"),
    );
    expect(out).toEqual({
      status: 200,
      body: { due: 0, sent: 0, failed: 0, late: 0, stuck: 0 },
      log: {
        route: "cron.mail-outbox",
        status: 200,
        error: null,
        due: 0,
        sent: 0,
        failed: 0,
        late: 0,
        stuck: 0,
      },
    });
  });
});
