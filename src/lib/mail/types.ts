/**
 * Correio (ADR-0024) — shared mail types. Pure types: safe to import from client
 * components. Nothing here ever carries a password except `MailCredentials` and
 * `MailAccountInput`, which only server code builds (`accounts.ts`, the account form's action).
 */

/** An account as the panel sees it. Never holds the password; `hasPassword` says whether one is set. */
export type MailAccount = {
  id: string;
  label: string;
  email: string;
  imapHost: string;
  imapPort: number;
  /** true = implicit TLS (993); false = STARTTLS required (143). Never plaintext. */
  imapTls: boolean;
  smtpHost: string;
  smtpPort: number;
  /** true = implicit TLS (465); false = STARTTLS required (587). Never plaintext. */
  smtpTls: boolean;
  username: string;
  /** APPEND sent mail to the Sent folder (false for Gmail, whose SMTP files the copy itself). */
  appendSent: boolean;
  sortOrder: number;
  hasPassword: boolean;
  /** ADR-0028 D2 — sanitised HTML added under each message; null = none. */
  signatureHtml: string | null;
  /** ADR-0028 A3 — the name beside the address in From; null = the bare address. */
  fromName: string | null;
};

/** Server only: an account plus its password, read from Vault for one request. */
export type MailCredentials = MailAccount & { password: string };

/** Server only: what the account form sends to "Testar ligação" before anything is saved. */
export type MailAccountInput = Pick<
  MailAccount,
  "email" | "imapHost" | "imapPort" | "imapTls" | "smtpHost" | "smtpPort" | "smtpTls" | "username"
> & { password: string };

export type SpecialUse =
  "\\Inbox" | "\\Sent" | "\\Trash" | "\\Archive" | "\\Junk" | "\\Drafts" | "\\All" | "\\Flagged";

export type MailboxInfo = {
  /** Full path, as passed back to every other call (`INBOX`, `[Gmail]/Sent Mail`, `INBOX.Sent`). */
  path: string;
  name: string;
  delimiter: string;
  parentPath: string;
  specialUse: SpecialUse | null;
  subscribed: boolean;
  /** false for `\Noselect` containers (Gmail's `[Gmail]`). */
  selectable: boolean;
  /** Only when asked for (`listMailboxes(…, { counts: true })`). */
  messages?: number;
  unseen?: number;
};

export type MailAddress = { name: string; address: string };

export type MessageSummary = {
  accountId: string;
  mailbox: string;
  uid: number;
  messageId: string | null;
  from: MailAddress[];
  to: MailAddress[];
  subject: string;
  /** The Date header, ISO 8601, or null. */
  date: string | null;
  /** When the server received it (INTERNALDATE), ISO 8601, or null. The sort key. */
  receivedAt: string | null;
  seen: boolean;
  flagged: boolean;
  hasAttachments: boolean;
  size?: number;
  snippet?: string;
};

export type MailPage = {
  messages: MessageSummary[];
  /** Pass as `beforeUid` for the next (older) page; null when there is nothing older. */
  nextBeforeUid: number | null;
};

export type AttachmentMeta = {
  /** Position in the parsed message; the key for downloading it (`fetchAttachment`). */
  index: number;
  filename: string;
  contentType: string;
  size: number;
  contentId: string | null;
  /** A `cid:` image the HTML body shows; hidden from the attachment list. Every other part is listed. */
  inline: boolean;
};

export type MessageDetail = {
  accountId: string;
  mailbox: string;
  uid: number;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  from: MailAddress[];
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  replyTo: MailAddress[];
  subject: string;
  date: string | null;
  seen: boolean;
  flagged: boolean;
  /** Plain-text body, when the message has one. */
  text: string | null;
  /**
   * The HTML body after `sanitizeEmailHtml`: no script, no event handlers, remote images moved to
   * `data-remote-src` (nothing loads), small `cid:` images inlined. Null when there is no HTML part.
   * Render it only inside `<iframe sandbox srcdoc>` (`buildSrcdoc`, ADR-0024 D3).
   */
  sanitizedHtml: string | null;
  /** True when the HTML body was too large or too deeply nested to sanitise: `text` stands in for it. */
  formattingOmitted?: boolean;
  attachments: AttachmentMeta[];
  /** How many remote images were held back ("Mostrar imagens"). */
  remoteImageCount: number;
};

export type SendAttachment = { filename: string; contentType: string; contentBase64: string };

export type SendInput = {
  accountId: string;
  /** Display name for the From header; the address is always the account's. */
  fromName?: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  inReplyTo?: string;
  references?: string[];
  attachments?: SendAttachment[];
};

export type SendResult = {
  messageId: string;
  accepted: string[];
  rejected: string[];
  /** The copy in Sent. A failed append never turns a sent message into a failed send. */
  appended: boolean;
  appendError: string | null;
};

export type UnifiedInboxError = { accountId: string; label: string; code: string; message: string };

export type UnifiedInbox = {
  messages: MessageSummary[];
  /** Per account: the next `beforeUid`, or null when that account has nothing older. */
  cursors: Record<string, number | null>;
  /** Accounts that failed this time; the others still answered. */
  errors: UnifiedInboxError[];
};

export type MoveTarget = "trash" | "archive" | "junk" | "inbox" | { path: string };

export type ConnectionCheck = {
  imap: { ok: true } | { ok: false; code: string; message: string };
  smtp: { ok: true } | { ok: false; code: string; message: string };
};
