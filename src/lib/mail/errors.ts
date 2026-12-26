/**
 * Correio — one error type for every mail failure, with a short code the UI maps to a
 * PT-PT message. A MailError's `message` is always one of the fixed strings below (or names input
 * the user typed): **never the server's response text**, which stays in `cause` for server logs
 * only. Never contains a password. `toClientError` is the shape to return to the browser.
 */

import { tr } from "@/i18n/mail";
export type MailErrorCode =
  | "auth_failed" // login refused
  | "tls_error" // certificate, handshake, STARTTLS missing or refused
  | "timeout" // connect, greeting, socket or the whole operation took too long
  | "host_blocked" // the host is an IP literal, internal, or resolves to a private address
  | "connect_failed" // DNS, refused, unreachable, dropped
  | "not_found" // account, mailbox, message or attachment
  | "no_password" // the account has no password in Vault
  | "no_folder" // no Sent / Trash / Archive folder to resolve
  | "too_large" // message or attachments over the limits
  | "invalid" // bad input (address, attachment, port…)
  | "server_error"; // anything else the server said (its text is not passed on)

export class MailError extends Error {
  readonly code: MailErrorCode;

  constructor(code: MailErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MailError";
    this.code = code;
  }
}

export const MAIL_ERROR_MESSAGES: Record<MailErrorCode, string> = {
  auth_failed: tr("The server refused the username or password."),
  tls_error: tr("The secure (TLS) connection to the mail server failed."),
  timeout: tr("The mail server did not respond in time."),
  host_blocked: tr("This mail server is not allowed."),
  connect_failed: tr("No connection to the mail server."),
  not_found: tr("Not found."),
  no_password: tr("The account has no saved password."),
  no_folder: tr("This account does not have the destination folder."),
  too_large: tr("Too large."),
  invalid: tr("Invalid data."),
  server_error: tr("The mail server refused the request."),
};

const TIMEOUT_CODES = new Set([
  "ETIMEDOUT",
  "ETIMEOUT",
  "ESOCKET_TIMEOUT",
  "CONNECT_TIMEOUT",
  "GREETING_TIMEOUT",
  "UPGRADE_TIMEOUT",
]);
const CONNECTION_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ESOCKET",
  "ECONNECTION",
  "EDNS",
  "NoConnection",
  "EConnectionClosed",
  "ClosedAfterConnectText",
]);
const TLS_CODE =
  /^(ETLS|ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT|UNABLE_TO_(GET|VERIFY)_|ClosedAfterConnectTLS|STARTTLS_INJECTION|HOSTNAME_MISMATCH)/;

/** Turns whatever imapflow or nodemailer threw into a MailError (a MailError passes through). */
export function toMailError(err: unknown): MailError {
  if (err instanceof MailError) return err;
  const e = (err ?? {}) as {
    code?: unknown;
    authenticationFailed?: unknown;
    responseCode?: unknown;
  };
  const code = typeof e.code === "string" ? e.code : "";
  const make = (c: MailErrorCode) => new MailError(c, MAIL_ERROR_MESSAGES[c], { cause: err });

  if (
    e.authenticationFailed === true ||
    code === "EAUTH" ||
    code === "AuthenticationFailure" ||
    e.responseCode === 535
  ) {
    return make("auth_failed");
  }
  if (TLS_CODE.test(code) || (code === "MissingServerExtension" && /tls/i.test(String(err))))
    return make("tls_error");
  if (TIMEOUT_CODES.has(code)) return make("timeout");
  if (CONNECTION_CODES.has(code)) return make("connect_failed");
  return make("server_error");
}

/** What a route or Server Action may send to the browser: a code and a fixed PT-PT message. */
export function toClientError(err: unknown): { code: MailErrorCode; message: string } {
  const e = toMailError(err);
  return { code: e.code, message: e.message };
}
