import { DEMO_MODE } from "../demo/flag";
import { tr } from "@/i18n/mail";
import "server-only";

/**
 * Correio (ADR-0024 D1) — sending through nodemailer 11.
 *
 * The message is built **once** with MailComposer (`buildRawMessage`); that same raw is sent over
 * SMTP with an explicit envelope (Bcc goes in the envelope only, never in a header) and then APPENDed
 * to Sent with `\Seen` when the account's `appendSent` is on. A failed append is reported in the
 * result (`appended: false`, `appendError`), never as a failed send: the mail is already out.
 *
 * Before connecting: port 465/587/25 and `resolveMailHost` (net.ts); the transport connects to the
 * vetted address with the hostname as TLS servername. Transport: implicit TLS when `smtpTls`, otherwise STARTTLS **required** (`requireTLS`); 15 s
 * connect, 10 s greeting, 30 s socket; no logger; URL and file access off in the composer, so an
 * attachment or an html `src` can never make the server read a file or fetch a URL.
 */
import nodemailer from "nodemailer";
import addressparser from "nodemailer/lib/addressparser";
import MailComposer from "nodemailer/lib/mail-composer";

import { MailError, toMailError } from "./errors";
import { appendToSent } from "./imap";
import { assertMailPort, resolveMailHost, type MailHostTarget } from "./net";
import type { MailAccountInput, MailCredentials, SendInput, SendResult } from "./types";

export const SMTP_TIMEOUTS = {
  connectionTimeout: 15_000,
  greetingTimeout: 10_000,
  socketTimeout: 30_000,
};
export const MAX_RECIPIENTS = 50;
export const MAX_ATTACHMENTS_BYTES = 20 * 1024 * 1024;

type SmtpTarget = Pick<
  MailAccountInput,
  "smtpHost" | "smtpPort" | "smtpTls" | "username" | "password"
>;

/** nodemailer options for a vetted target: connect to the address, check TLS against the name. */
export function smtpOptions(account: SmtpTarget, target: MailHostTarget) {
  return {
    host: target.address,
    servername: target.servername,
    port: account.smtpPort,
    secure: account.smtpTls,
    requireTLS: !account.smtpTls,
    auth: { user: account.username, pass: account.password },
    logger: false,
    debug: false,
    tls: { minVersion: "TLSv1.2" as const, servername: target.servername },
    ...SMTP_TIMEOUTS,
  };
}

/** Port allowlist + `resolveMailHost` (net.ts), then a transport bound to the vetted address. */
async function vettedTransport(account: SmtpTarget) {
  if (DEMO_MODE) throw await (await import("../demo/mail-refusal")).mailRefusal();
  assertMailPort("smtp", account.smtpPort);
  const target = await resolveMailHost(account.smtpHost);
  return nodemailer.createTransport(smtpOptions(account, target));
}

// Deliberately simple: one @, no spaces, no angle brackets or commas (those would be a second
// address smuggled into one field), a dot in the domain.
const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

/**
 * nodemailer 11 leaves an address it cannot read ("ana(@example.com") out of the envelope. The message
 * is built and sent in two steps here, so nothing would report it: refuse the address by name instead.
 */
const isReadable = (a: string) => {
  const entries = addressparser(a, { flatten: true });
  return entries.length === 1 && Boolean(entries[0]?.address);
};

function cleanList(list: string[] | undefined, field: string): string[] {
  const out = (list ?? []).map((a) => a.trim()).filter(Boolean);
  for (const a of out) {
    if (!ADDRESS.test(a) || !isReadable(a))
      throw new MailError("invalid", tr("Invalid address in {field}: {a}", { field, a }));
  }
  return out;
}

const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

export type BuiltMessage = {
  raw: Buffer;
  messageId: string;
  envelope: { from: string; to: string[] };
};

/** Builds the RFC 5322 message once; the same bytes are sent and appended to Sent. */
/** ADR-0028 D3 — the header that marks a draft torrelume wrote (and may replace). */
export const TORRELUME_DRAFT_HEADER = "X-Torrelume-Draft";

export async function buildRawMessage(
  account: Pick<MailCredentials, "email">,
  input: SendInput,
  opts: {
    date?: Date;
    /** ADR-0028 D3 — a draft may have no recipient yet. */ draft?: boolean;
    /** A Message-ID chosen before the build (Atlas's draft is audited by it first). */
    messageId?: string;
    /** Extra fixed headers (Atlas's draft marker). Values are made one line. */
    extraHeaders?: Readonly<Record<string, string>>;
  } = {},
): Promise<BuiltMessage> {
  const to = cleanList(input.to, tr("To"));
  const cc = cleanList(input.cc, "Cc");
  const bcc = cleanList(input.bcc, "Bcc");
  if (to.length + cc.length + bcc.length === 0 && !opts.draft) {
    throw new MailError("invalid", tr("Add at least one recipient."));
  }
  if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) {
    throw new MailError(
      "invalid",
      tr("Up to {MAX_RECIPIENTS} recipients per message.", { MAX_RECIPIENTS }),
    );
  }

  let total = 0;
  const attachments = (input.attachments ?? []).map((a) => {
    if (!/^[A-Za-z0-9+/=\s]*$/.test(a.contentBase64)) {
      throw new MailError(
        "invalid",
        tr("Invalid attachment: {filename}", { filename: a.filename }),
      );
    }
    const content = Buffer.from(a.contentBase64, "base64");
    total += content.byteLength;
    return {
      filename: oneLine(a.filename) || tr("attachment"),
      contentType: oneLine(a.contentType) || "application/octet-stream",
      content,
    };
  });
  if (total > MAX_ATTACHMENTS_BYTES) {
    throw new MailError("too_large", tr("Attachments exceed 20 MB."));
  }

  const composer = new MailComposer({
    from: input.fromName
      ? { name: oneLine(input.fromName), address: account.email }
      : account.email,
    to,
    cc,
    bcc,
    subject: oneLine(input.subject),
    text: input.text,
    ...(input.html ? { html: input.html } : {}),
    ...(input.inReplyTo ? { inReplyTo: oneLine(input.inReplyTo) } : {}),
    ...(input.references && input.references.length > 0
      ? { references: input.references.map(oneLine) }
      : {}),
    attachments,
    // ADR-0028 D3 — torrelume's own drafts carry a marker: only those are ever replaced by a save.
    ...(opts.draft || opts.extraHeaders
      ? {
          headers: {
            ...Object.fromEntries(
              Object.entries(opts.extraHeaders ?? {}).map(([k, v]) => [k, oneLine(v)]),
            ),
            ...(opts.draft ? { [TORRELUME_DRAFT_HEADER]: "1" } : {}),
          },
        }
      : {}),
    ...(opts.messageId ? { messageId: oneLine(opts.messageId) } : {}),
    date: opts.date ?? new Date(),
    disableUrlAccess: true,
    disableFileAccess: true,
  });
  const node = composer.compile();
  // A draft keeps its Bcc header (a sent message never does): continuing it must not lose them.
  if (opts.draft) (node as unknown as { keepBcc: boolean }).keepBcc = true;
  const envelope = node.getEnvelope();
  const raw = await node.build();
  return {
    raw,
    messageId: node.messageId(),
    envelope: { from: envelope.from || account.email, to: envelope.to },
  };
}

/** Sends `input` from `account`, then files the same raw in Sent (unless `appendSent` is off). */
export async function sendMail(account: MailCredentials, input: SendInput): Promise<SendResult> {
  if (input.accountId !== account.id) {
    throw new MailError("invalid", tr("The message does not belong to this account."));
  }
  const built = await buildRawMessage(account, input);
  return sendRaw(account, built);
}

/**
 * Sends an already built message (the scheduled `.eml`) with its envelope, then files
 * the same bytes in Sent. Throws `MailError` when SMTP refuses; a failed append is in the result.
 */
export async function sendRaw(
  account: MailCredentials,
  built: Pick<BuiltMessage, "raw" | "messageId" | "envelope">,
): Promise<SendResult> {
  let info: { accepted?: unknown[]; rejected?: unknown[] };
  let transport: Awaited<ReturnType<typeof vettedTransport>> | undefined;
  try {
    transport = await vettedTransport(account);
    info = await transport.sendMail({ envelope: built.envelope, raw: built.raw });
  } catch (err) {
    throw toMailError(err);
  } finally {
    transport?.close();
  }

  const asStrings = (list: unknown[] | undefined) =>
    (list ?? []).map((a) =>
      typeof a === "string" ? a : String((a as { address?: unknown }).address ?? ""),
    );

  let appended = false;
  let appendError: string | null = null;
  if (account.appendSent) {
    try {
      await appendToSent(account, built.raw);
      appended = true;
    } catch (err) {
      appendError = toMailError(err).message;
    }
  }

  return {
    messageId: built.messageId,
    accepted: asStrings(info.accepted),
    rejected: asStrings(info.rejected),
    appended,
    appendError,
  };
}

/** SMTP half of "Testar ligação": connect, STARTTLS if required, authenticate, quit. */
export async function verifySmtp(account: SmtpTarget): Promise<void> {
  let transport: Awaited<ReturnType<typeof vettedTransport>> | undefined;
  try {
    transport = await vettedTransport(account);
    await transport.verify();
  } catch (err) {
    throw toMailError(err);
  } finally {
    transport?.close();
  }
}
