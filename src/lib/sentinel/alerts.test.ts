/**
 * @vitest-environment node
 *
 * ADR-0021 D5: critical events are pushed grouped, at most 6 messages a day; Telegram
 * first, e-mail when Telegram is not configured or fails; no secret ever reaches a message or an
 * error string.
 */
import net from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { planAlert } from "./alerts";
import { channelsFromEnv, deliverAlert, secretFromEnv, type AlertChannels } from "./channels";
import { DEFAULT_SENTINEL_CONFIG as C, parseSentinelConfig } from "./config";
import { redactSecrets } from "./redact";
import { buildMessage, sendSmtpMail, SmtpError, type SmtpConfig } from "./smtp";
import { NOW } from "./test-fixtures";
import type { PendingEvent } from "./types";

const at = (secondsAgo: number): string =>
  new Date(NOW.getTime() - secondsAgo * 1000).toISOString();

function event(
  id: number,
  secondsAgo: number,
  overrides: Partial<PendingEvent> = {},
): PendingEvent {
  return {
    id,
    createdAt: at(secondsAgo),
    rule: "mandate.out_of_scope",
    severity: "critical",
    mandateId: null,
    actionTaken: "paused_mandate",
    summary: `builder 1111: 3 pedidos recusados (evento ${id})`,
    ...overrides,
  };
}

const ctx = (sentToday = 0) => ({
  now: NOW,
  sentToday,
  siteUrl: "https://control.example.ts.net",
});

describe("planAlert: grouping", () => {
  it("has nothing to send without pending critical events", () => {
    expect(planAlert([], ctx(), C)).toEqual({ send: false, reason: "nothing_pending" });
    expect(planAlert([event(1, 600, { severity: "alert" })], ctx(), C)).toEqual({
      send: false,
      reason: "nothing_pending",
    });
  });

  it("waits while the newest event is younger than the grouping window", () => {
    expect(planAlert([event(1, 10)], ctx(), C)).toEqual({ send: false, reason: "grouping" });
  });

  it("sends every pending event as one message once the burst has settled", () => {
    const decision = planAlert([event(2, 70), event(1, 120), event(3, 60)], ctx(), C);
    expect(decision.send).toBe(true);
    if (!decision.send) return;
    expect(decision.plan.events.map((e) => e.id)).toEqual([1, 2, 3]);
    expect(decision.plan.text.split("\n")[0]).toBe("[CRÍTICO] Torrelume Sentinela: 3 alertas");
    expect(decision.plan.text).toContain("https://control.example.ts.net/sentinela");
    expect(decision.plan.text).toContain("(1/6 hoje)");
  });

  it("does not let a trickle hold the first event back for more than 5 windows", () => {
    const decision = planAlert([event(1, 5 * 45 + 1), event(2, 5)], ctx(), C);
    expect(decision.send).toBe(true);
  });

  it("leaves events older than 24 h to the briefing", () => {
    expect(planAlert([event(1, 25 * 3600)], ctx(), C)).toEqual({
      send: false,
      reason: "nothing_pending",
    });
  });

  it("lists at most maxListed events and says how many more there are", () => {
    const many = Array.from({ length: 13 }, (_, i) => event(i + 1, 300 + i));
    const decision = planAlert(many, ctx(), C);
    if (!decision.send) throw new Error("expected a send");
    expect(decision.plan.events).toHaveLength(13);
    expect(decision.plan.text).toContain("e mais 3 na página Sentinela");
  });
});

describe("planAlert: at most 6 messages a day", () => {
  it("allows the 6th message and marks it as the last one of the day", () => {
    const decision = planAlert([event(1, 120)], ctx(5), C);
    if (!decision.send) throw new Error("expected a send");
    expect(decision.plan.lastOfDay).toBe(true);
    expect(decision.plan.text).toContain("(6/6 hoje: o resto fica para o próximo briefing)");
  });

  it("refuses a 7th message (the events stay un-notified for the briefing)", () => {
    expect(planAlert([event(1, 120)], ctx(6), C)).toEqual({ send: false, reason: "daily_cap" });
  });

  it("follows the configured cap", () => {
    const config = parseSentinelConfig({ alerts: { maxPerDay: 2 } });
    expect(planAlert([event(1, 120)], ctx(2), config)).toEqual({
      send: false,
      reason: "daily_cap",
    });
  });
});

describe("planAlert: nothing secret in a message", () => {
  it("redacts keys and tokens that an event summary may carry", () => {
    const leaky = event(1, 120, {
      rule: "security.secret_leak",
      // assembled at run time so the repo's secret scan does not read the fixture as a real key
      summary: `found ${"gsk"}_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345 and sk-bf-abc123def456 in a log\nline two`,
    });
    const decision = planAlert([leaky], ctx(), C);
    if (!decision.send) throw new Error("expected a send");
    expect(decision.plan.text).not.toContain("gsk_ABCD");
    expect(decision.plan.text).not.toContain("sk-bf-abc");
    expect(decision.plan.text).toContain(
      "Segurança: found [redacted] and [redacted] in a log line two",
    );
  });
});

describe("deliverAlert: Telegram, then e-mail", () => {
  const telegram = { botToken: "123456789:AAH-secret-telegram-token-value-000000", chatId: "42" };
  const email: SmtpConfig = {
    host: "smtp.example.test",
    port: 465,
    user: "noreply@example.com",
    pass: "smtp-password-123",
    from: "noreply@example.com",
    to: "alex@example.test",
  };
  const message = { subject: "s", text: "t" };
  const okFetch = vi.fn(async () => Response.json({ ok: true, result: { message_id: 7 } }));
  const badFetch = vi.fn(async () => {
    throw new TypeError(
      `fetch failed for https://api.telegram.org/bot${telegram.botToken}/sendMessage`,
    );
  });

  it("uses Telegram when it is configured and works", async () => {
    const sendMail = vi.fn();
    const result = await deliverAlert(message, { telegram, email }, { fetch: okFetch, sendMail });
    expect(result).toEqual({ ok: true, channel: "telegram", errors: [] });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("falls back to e-mail when Telegram fails, without leaking the bot token", async () => {
    const sendMail = vi.fn(async () => undefined);
    const result = await deliverAlert(message, { telegram, email }, { fetch: badFetch, sendMail });
    expect(result.ok).toBe(true);
    expect(result.channel).toBe("email");
    expect(result.errors).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("AAH-secret");
    expect(sendMail).toHaveBeenCalledWith(email, message);
  });

  it("uses e-mail when Telegram is not configured", async () => {
    const sendMail = vi.fn(async () => undefined);
    const result = await deliverAlert(
      message,
      { telegram: null, email },
      { fetch: okFetch, sendMail },
    );
    expect(result.channel).toBe("email");
    expect(okFetch).not.toHaveBeenCalledWith(
      expect.stringContaining("api.telegram.org"),
      expect.anything(),
    );
  });

  it("reports failure when both fail, and when nothing is configured", async () => {
    const sendMail = vi.fn(async () => {
      throw new SmtpError("auth", 535);
    });
    const both = await deliverAlert(message, { telegram, email }, { fetch: badFetch, sendMail });
    expect(both).toMatchObject({ ok: false, channel: null });
    expect(both.errors[1]).toBe("SmtpError: smtp: auth (535)");
    expect(JSON.stringify(both)).not.toContain(email.pass);

    const none = await deliverAlert(message, { telegram: null, email: null });
    expect(none).toEqual({ ok: false, channel: null, errors: ["no alert channel configured"] });
  });

  it("reads the channels from the stack's variable names", () => {
    const channels: AlertChannels = channelsFromEnv({
      TELEGRAM_BOT_TOKEN: "t",
      TELEGRAM_ADMIN_CHAT_ID: " ",
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "465",
      SMTP_USER: "noreply@example.com",
      SMTP_PASS: "p",
      SMTP_ADMIN_EMAIL: "noreply@example.com",
      SMTP_SENDER_NAME: '"Torrelume"',
      ADMIN_EMAIL: "owner@example.test",
    });
    expect(channels.telegram).toBeNull();
    expect(channels.email).toMatchObject({
      host: "smtp.example.com",
      port: 465,
      to: "owner@example.test",
    });
  });
});

/* -------------------------------------------------------------------------- */
/* SMTP, against a scripted fake server                                       */
/* -------------------------------------------------------------------------- */

interface FakeServer {
  readonly port: number;
  readonly received: string[];
  close(): Promise<void>;
}

/** A tiny scripted SMTP server: answers by the first word of each command. */
function fakeSmtp(
  options: { starttls?: boolean; auth?: string; authCode?: number; inject?: string } = {},
): Promise<FakeServer> {
  const received: string[] = [];
  const server = net.createServer((socket) => {
    let inData = false;
    let buffer = "";
    socket.write("220 fake ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      let index = buffer.indexOf("\r\n");
      while (index !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        received.push(line);
        if (inData) {
          if (line === ".") {
            inData = false;
            socket.write("250 queued\r\n");
          }
        } else {
          const verb = line.split(" ")[0]?.toUpperCase();
          if (verb === "EHLO") {
            const caps = [
              options.starttls ? "STARTTLS" : null,
              `AUTH ${options.auth ?? "PLAIN LOGIN"}`,
            ]
              .filter(Boolean)
              .map((cap) => `250-${cap}`);
            socket.write(`250-fake\r\n${caps.join("\r\n")}\r\n250 SIZE 1000000\r\n`);
          } else if (verb === "STARTTLS") socket.write(`220 ready\r\n${options.inject ?? ""}`);
          else if (verb === "AUTH") socket.write(`${options.authCode ?? 235} ok\r\n`);
          else if (verb === "MAIL" || verb === "RCPT") socket.write("250 ok\r\n");
          else if (verb === "DATA") {
            inData = true;
            socket.write("354 go\r\n");
          } else if (verb === "QUIT") {
            socket.write("221 bye\r\n");
            socket.end();
          } else socket.write("502 no\r\n");
        }
        index = buffer.indexOf("\r\n");
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as net.AddressInfo;
      resolve({
        port: address.port,
        received,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

const plainConnect = (secure: boolean) => (config: SmtpConfig) =>
  new Promise<{ socket: net.Socket; secure: boolean }>((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port: config.port }, () =>
      resolve({ socket, secure }),
    );
    socket.once("error", reject);
  });

describe("sendSmtpMail", () => {
  let server: FakeServer | null = null;
  afterEach(async () => {
    await server?.close();
    server = null;
  });

  const config = (port: number): SmtpConfig => ({
    host: "smtp.example.test",
    port,
    user: "noreply@example.com",
    pass: "s3cret-pass",
    from: "noreply@example.com",
    fromName: '"Torrelume"',
    to: "owner@example.test",
    timeoutMs: 2000,
  });

  it("sends one message over an encrypted connection with AUTH PLAIN", async () => {
    server = await fakeSmtp();
    await sendSmtpMail(
      config(server.port),
      { subject: "[Torrelume Sentinela] Kill switch", text: "olá\nlinha 2" },
      {
        connect: plainConnect(true),
        now: () => NOW,
      },
    );
    const r = server.received;
    expect(r[0]).toBe("EHLO example.com");
    expect(r[1]).toBe(
      `AUTH PLAIN ${Buffer.from("\0noreply@example.com\0s3cret-pass").toString("base64")}`,
    );
    expect(r).toContain("MAIL FROM:<noreply@example.com>");
    expect(r).toContain("RCPT TO:<owner@example.test>");
    expect(r).toContain("Subject: [Torrelume Sentinela] Kill switch");
    expect(r).toContain("Content-Transfer-Encoding: base64");
    expect(r.at(-1)).toBe("QUIT");
  });

  it("refuses to authenticate over plain TCP when the server offers no STARTTLS", async () => {
    server = await fakeSmtp({ starttls: false });
    await expect(
      sendSmtpMail(
        config(server.port),
        { subject: "s", text: "t" },
        { connect: plainConnect(false) },
      ),
    ).rejects.toThrow("smtp: STARTTLS not offered");
    expect(server.received.some((line) => line.startsWith("AUTH"))).toBe(false);
  });

  it("upgrades with STARTTLS before AUTH when it is offered", async () => {
    server = await fakeSmtp({ starttls: true });
    const upgrade = vi.fn(async (socket: net.Socket) => socket);
    await sendSmtpMail(
      config(server.port),
      { subject: "s", text: "t" },
      { connect: plainConnect(false), upgrade },
    );
    expect(upgrade).toHaveBeenCalledTimes(1);
    const r = server.received;
    expect(r.slice(0, 3)).toEqual(["EHLO example.com", "STARTTLS", "EHLO example.com"]);
  });

  it("falls back to AUTH LOGIN, and reports a refused login by code only", async () => {
    server = await fakeSmtp({ auth: "LOGIN", authCode: 535 });
    const error = await sendSmtpMail(
      config(server.port),
      { subject: "s", text: "t" },
      {
        connect: plainConnect(true),
      },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SmtpError);
    expect(String(error)).toBe("SmtpError: smtp: auth (535)");
    expect(String(error)).not.toContain("s3cret");
  });

  it("refuses header injection through the addresses and encodes a non-ASCII subject", async () => {
    await expect(
      sendSmtpMail(
        { ...config(1), to: "a@b.example\r\nBcc: x@y.example" },
        { subject: "s", text: "t" },
      ),
    ).rejects.toThrow("invalid address");
    const raw = buildMessage(config(1), { subject: "Atenção\r\nBcc: x@y.example", text: "x" }, NOW);
    expect(raw).not.toMatch(/\r\nBcc:/);
    expect(raw).toContain("Subject: =?UTF-8?B?");
    expect(raw).toContain("From: Torrelume <noreply@example.com>");
  });
});

describe("redactSecrets", () => {
  it("removes the credential shapes torrelume deals with", () => {
    const text = [
      "gsk_abcd1234efgh",
      "sk-bf-0123456789",
      "sk-ant-oat01-ABCDEFGHIJ",
      "Bearer abcdefghijklmnop",
      "postgres://torrelume_sentinel:pw123@supabase-db:5432/postgres",
      // fake shapes, assembled at run time (the repo's secret scan reads literals)
      ["123456789", "AAHabcdefghijklmnopqrstuvwxyz012345"].join(":"),
      ["eyJhbGciOiJIUzI1NiJ9", "eyJyb2xlIjoic2VydmljZSJ9", "c2lnbmF0dXJlLXZhbHVl"].join("."),
    ].join(" ");
    const out = redactSecrets(text);
    for (const secret of [
      "abcd1234",
      "0123456789",
      "oat01",
      "abcdefghijklmnop",
      "pw123",
      "AAHabc",
      "eyJhbGci",
    ]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain("supabase-db:5432/postgres");
  });
});

describe("cap exemptions, the sentinel's own bot, STARTTLS injection", () => {
  it("past the daily cap only kill switch, secret, security, hardening and degraded go out", () => {
    const pending = [
      event(1, 300, { rule: "spend.mandate.day_100" }),
      event(2, 300, { rule: "kill_switch" }),
      event(3, 300, { rule: "secret.leak" }),
      event(4, 300, { rule: "security.rls_off" }),
      event(5, 300, { rule: "hardening.pg_net" }),
      event(6, 300, { rule: "liveness.gateway" }),
    ];
    const decision = planAlert(pending, ctx(6), C);
    if (!decision.send) throw new Error("expected a send");
    expect(decision.plan.events.map((e) => e.id)).toEqual([2, 3, 4, 5]);
    expect(decision.plan.text).toContain("fora do limite de 6 por dia");
    expect(planAlert([event(1, 300, { rule: "liveness.gateway" })], ctx(6), C)).toEqual({
      send: false,
      reason: "daily_cap",
    });
  });

  it("uses SENTINEL_TELEGRAM_BOT_TOKEN (from a file) and never the app's bot", () => {
    const files: Record<string, string> = {
      "/run/secrets/tg": "999999:SENTINEL-OWN-TOKEN-xxxxxxxxxxxxxxxxxxxx\n",
    };
    const channels = channelsFromEnv(
      {
        SENTINEL_TELEGRAM_BOT_TOKEN_FILE: "/run/secrets/tg",
        SENTINEL_TELEGRAM_CHAT_ID: "7",
        TELEGRAM_BOT_TOKEN: "111:app-token",
        TELEGRAM_ADMIN_CHAT_ID: "1",
      },
      (path) => files[path] ?? "",
    );
    expect(channels.telegram).toEqual({
      botToken: "999999:SENTINEL-OWN-TOKEN-xxxxxxxxxxxxxxxxxxxx",
      chatId: "7",
    });
    // Never the app's (Atlas') bot token; the chat id alone may come from the app.
    const atlasOnly = channelsFromEnv({
      TELEGRAM_BOT_TOKEN: "111:app-token",
      TELEGRAM_ADMIN_CHAT_ID: "1",
    });
    expect(atlasOnly.telegram).toBeNull();
    expect(secretFromEnv({ X_FILE: "/f" }, "X", () => "  \n")).toBeNull();
  });

  it("refuses to go on when the server sends bytes after its 220 to STARTTLS (pre-TLS injection)", async () => {
    const server = await fakeSmtp({ starttls: true, inject: "250 injected-before-tls\r\n" });
    try {
      const upgrade = vi.fn(async (socket: net.Socket) => socket);
      await expect(
        sendSmtpMail(
          {
            host: "smtp.example.test",
            port: server.port,
            user: "u@example.com",
            pass: "p",
            from: "noreply@example.com",
            to: "owner@example.test",
            timeoutMs: 2000,
          },
          { subject: "s", text: "t" },
          { connect: plainConnect(false), upgrade },
        ),
      ).rejects.toThrow("smtp: starttls: data before the TLS handshake");
      expect(upgrade).not.toHaveBeenCalled();
      expect(server.received.some((line) => line.startsWith("AUTH"))).toBe(false);
    } finally {
      await server.close();
    }
  });
});
