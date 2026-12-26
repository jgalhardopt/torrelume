/**
 * The sentinel's e-mail fallback (ADR-0021 D5: Telegram first, e-mail when Telegram is
 * not configured or fails), sent through the stack's own SMTP account (noreply@example.com on
 * smtp.example.com:465, the one GoTrue already uses).
 *
 * A deliberately small client instead of a dependency (ADR-0021 R5): implicit TLS on port 465,
 * STARTTLS on any other port, and it refuses to authenticate over a connection that is not
 * encrypted. Certificates are verified (Node's default trust store, SNI = host). One plain-text
 * message, base64 body (no dot-stuffing, no 8-bit issues), no attachments.
 *
 * Errors name the stage and the SMTP code only: never the password, never the server's text
 * (which can echo what we sent).
 */
import { randomBytes } from "node:crypto";
import net from "node:net";
import tls from "node:tls";

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly pass: string;
  /** Envelope and header sender, e.g. noreply@example.com. */
  readonly from: string;
  readonly fromName?: string;
  readonly to: string;
  readonly timeoutMs?: number;
}

export interface SmtpMessage {
  readonly subject: string;
  readonly text: string;
}

/** A socket and whether it is already encrypted. */
export interface SmtpConnection {
  readonly socket: net.Socket;
  readonly secure: boolean;
}

export interface SmtpDeps {
  /** Opens the connection. Default: TLS on 465, plain TCP (then STARTTLS) elsewhere. */
  readonly connect?: (config: SmtpConfig) => Promise<SmtpConnection>;
  /** Wraps a plain socket after STARTTLS. Default: tls.connect with SNI and verification. */
  readonly upgrade?: (socket: net.Socket, host: string) => Promise<net.Socket>;
  readonly now?: () => Date;
}

export class SmtpError extends Error {
  constructor(
    readonly stage: string,
    readonly code: number | null,
  ) {
    super(`smtp: ${stage}${code === null ? "" : ` (${code})`}`);
    this.name = "SmtpError";
  }
}

const ADDRESS_RE = /^[^\s<>@,;:"()[\]\\]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const DEFAULT_TIMEOUT_MS = 20_000;

function defaultConnect(config: SmtpConfig): Promise<SmtpConnection> {
  const timeout = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const onError = (): void => reject(new SmtpError("connect", null));
    if (config.port === 465) {
      const socket = tls.connect({
        host: config.host,
        port: config.port,
        servername: config.host,
        minVersion: "TLSv1.2",
        timeout,
      });
      socket.once("secureConnect", () => {
        socket.off("error", onError);
        resolve({ socket, secure: true });
      });
      socket.once("error", onError);
    } else {
      const socket = net.connect({ host: config.host, port: config.port, timeout });
      socket.once("connect", () => {
        socket.off("error", onError);
        resolve({ socket, secure: false });
      });
      socket.once("error", onError);
    }
  });
}

function defaultUpgrade(socket: net.Socket, host: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const secure = tls.connect({ socket, servername: host, minVersion: "TLSv1.2" });
    secure.once("secureConnect", () => resolve(secure));
    secure.once("error", () => reject(new SmtpError("starttls", null)));
  });
}

interface Reply {
  readonly code: number;
  readonly lines: readonly string[];
}

/** Reads SMTP replies (multi-line `250-…` up to `250 …`) from whichever socket is current. */
class Conversation {
  private buffer = "";
  private current: string[] = [];
  private readonly replies: Reply[] = [];
  private waiter: ((reply: Reply | Error) => void) | null = null;
  private failure: Error | null = null;
  private socket: net.Socket | null = null;
  private readonly onData = (chunk: Buffer): void => this.feed(chunk.toString("latin1"));
  private readonly onEnd = (): void => this.fail(new SmtpError("connection closed", null));

  constructor(private readonly timeoutMs: number) {}

  attach(socket: net.Socket): void {
    this.detach();
    this.socket = socket;
    socket.on("data", this.onData);
    socket.on("error", this.onEnd);
    socket.on("close", this.onEnd);
  }

  /** Anything received but not consumed yet (queued replies, a partial line, a partial reply). */
  hasPending(): boolean {
    return this.replies.length > 0 || this.buffer.length > 0 || this.current.length > 0;
  }

  /** Forget everything read so far: after STARTTLS, nothing from the plain connection may count. */
  reset(): void {
    this.buffer = "";
    this.current = [];
    this.replies.length = 0;
    this.failure = null;
  }

  detach(): void {
    if (!this.socket) return;
    this.socket.off("data", this.onData);
    this.socket.off("error", this.onEnd);
    this.socket.off("close", this.onEnd);
    this.socket = null;
  }

  private feed(text: string): void {
    this.buffer += text;
    if (this.buffer.length > 64_000) {
      this.fail(new SmtpError("reply too long", null));
      return;
    }
    let index = this.buffer.indexOf("\r\n");
    while (index !== -1) {
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 2);
      const match = /^(\d{3})([ -]?)(.*)$/.exec(line);
      if (match) {
        this.current.push(match[3] ?? "");
        if (match[2] !== "-") {
          this.push({ code: Number(match[1]), lines: this.current });
          this.current = [];
        }
      }
      index = this.buffer.indexOf("\r\n");
    }
  }

  private push(reply: Reply): void {
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = null;
      waiter(reply);
    } else {
      this.replies.push(reply);
    }
  }

  private fail(error: Error): void {
    this.failure ??= error;
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = null;
      waiter(error);
    }
  }

  read(stage: string): Promise<Reply> {
    const queued = this.replies.shift();
    if (queued) return Promise.resolve(queued);
    if (this.failure) return Promise.reject(new SmtpError(stage, null));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new SmtpError(`${stage} timed out`, null));
      }, this.timeoutMs);
      this.waiter = (reply) => {
        clearTimeout(timer);
        if (reply instanceof Error) reject(new SmtpError(stage, null));
        else resolve(reply);
      };
    });
  }
}

function write(socket: net.Socket, line: string): void {
  socket.write(`${line}\r\n`);
}

async function expect(
  conversation: Conversation,
  stage: string,
  ok: readonly number[],
): Promise<Reply> {
  const reply = await conversation.read(stage);
  if (!ok.includes(reply.code)) throw new SmtpError(stage, reply.code);
  return reply;
}

function capabilities(reply: Reply): Set<string> {
  return new Set(reply.lines.slice(1).map((line) => line.trim().toUpperCase()));
}

function authMethods(caps: Set<string>): Set<string> {
  for (const cap of caps) {
    if (cap.startsWith("AUTH ") || cap.startsWith("AUTH=")) {
      return new Set(cap.slice(5).split(/\s+/).filter(Boolean));
    }
  }
  return new Set();
}

const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");

function encodeWord(text: string): string {
  const flat = text.replace(/[\r\n]+/g, " ").trim();
  return /^[\x20-\x7e]*$/.test(flat) && !/[=?"]/.test(flat) ? flat : `=?UTF-8?B?${b64(flat)}?=`;
}

/** The whole RFC 5322 message, CRLF line endings, base64 body wrapped at 76. */
export function buildMessage(config: SmtpConfig, message: SmtpMessage, now: Date): string {
  const name = (config.fromName ?? "").replace(/^["']|["']$/g, "").trim();
  const domain = config.from.split("@")[1] ?? "localhost";
  const body = b64(message.text.replace(/\r?\n/g, "\r\n")).replace(/.{1,76}/g, "$&\r\n");
  const headers = [
    `From: ${name ? `${encodeWord(name)} ` : ""}<${config.from}>`,
    `To: <${config.to}>`,
    `Subject: ${encodeWord(message.subject)}`,
    `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomBytes(12).toString("hex")}@${domain}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "Auto-Submitted: auto-generated",
  ];
  return `${headers.join("\r\n")}\r\n\r\n${body}`;
}

export async function sendSmtpMail(
  config: SmtpConfig,
  message: SmtpMessage,
  deps: SmtpDeps = {},
): Promise<void> {
  if (!ADDRESS_RE.test(config.from) || !ADDRESS_RE.test(config.to)) {
    throw new SmtpError("invalid address", null);
  }
  if (!config.host || !config.user || !config.pass) throw new SmtpError("not configured", null);

  const conversation = new Conversation(config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const opened = await (deps.connect ?? defaultConnect)(config);
  let socket = opened.socket;
  conversation.attach(socket);
  const helo = `EHLO ${config.from.split("@")[1] ?? "localhost"}`;

  try {
    await expect(conversation, "greeting", [220]);
    write(socket, helo);
    let caps = capabilities(await expect(conversation, "ehlo", [250]));

    if (!opened.secure) {
      if (!caps.has("STARTTLS")) throw new SmtpError("STARTTLS not offered", null);
      write(socket, "STARTTLS");
      await expect(conversation, "starttls", [220]);
      // STARTTLS command injection (CVE-2011-0411 class): bytes sent after the 220, before the
      // handshake, would be read as if they came over TLS. Refuse instead of upgrading.
      if (conversation.hasPending())
        throw new SmtpError("starttls: data before the TLS handshake", null);
      conversation.detach();
      socket = await (deps.upgrade ?? defaultUpgrade)(socket, config.host);
      conversation.reset();
      conversation.attach(socket);
      write(socket, helo);
      caps = capabilities(await expect(conversation, "ehlo after starttls", [250]));
    }

    const methods = authMethods(caps);
    if (methods.has("PLAIN")) {
      write(socket, `AUTH PLAIN ${b64(`\u0000${config.user}\u0000${config.pass}`)}`);
      await expect(conversation, "auth", [235]);
    } else if (methods.has("LOGIN")) {
      write(socket, "AUTH LOGIN");
      await expect(conversation, "auth", [334]);
      write(socket, b64(config.user));
      await expect(conversation, "auth", [334]);
      write(socket, b64(config.pass));
      await expect(conversation, "auth", [235]);
    } else {
      throw new SmtpError("no supported AUTH method", null);
    }

    write(socket, `MAIL FROM:<${config.from}>`);
    await expect(conversation, "mail from", [250]);
    write(socket, `RCPT TO:<${config.to}>`);
    await expect(conversation, "rcpt to", [250, 251]);
    write(socket, "DATA");
    await expect(conversation, "data", [354]);
    socket.write(`${buildMessage(config, message, (deps.now ?? (() => new Date()))())}\r\n.\r\n`);
    await expect(conversation, "message", [250]);
    write(socket, "QUIT");
    await conversation.read("quit").catch(() => undefined);
  } finally {
    conversation.detach();
    socket.destroy();
  }
}
