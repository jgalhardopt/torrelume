/**
 * Correio — reply and forward builders. Pure functions, safe in the browser (the composer
 * prefills from them) and on the server (`smtp.ts`).
 */
import { tr } from "@/i18n/mail";
import type { MailAddress, MessageDetail } from "./types";
import { quotedMoment } from "./when";

// "Re:", "RE:", "Res:", "AW:", "SV:", "Re[2]:" … and the forward prefixes, in any case, repeated.
const REPLY_PREFIX = /^\s*(?:re|res|aw|sv|antw)(?:\[\d+\])?\s*:\s*/i;
const FORWARD_PREFIX = /^\s*(?:fwd?|enc|tr|wg|rv)(?:\[\d+\])?\s*:\s*/i;

/** "Re: <subject>", never "Re: Re: …"; a foreign "RE:"/"Res:" becomes "Re:". */
export function replySubject(subject: string): string {
  let rest = subject.trim();
  while (REPLY_PREFIX.test(rest)) rest = rest.replace(REPLY_PREFIX, "");
  return rest ? `Re: ${rest}` : "Re:";
}

/** "Fwd: <subject>", never "Fwd: Fwd: …"; "Enc:"/"FW:" become "Fwd:". */
export function forwardSubject(subject: string): string {
  let rest = subject.trim();
  while (FORWARD_PREFIX.test(rest)) rest = rest.replace(FORWARD_PREFIX, "");
  return rest ? `Fwd: ${rest}` : "Fwd:";
}

const MAX_REFERENCES = 20;

/**
 * In-Reply-To and References for a reply: the parent's references plus its own id, deduplicated.
 * A parent without References but with a single-id In-Reply-To starts from that id instead
 * (RFC 5322 §3.6.4), so the thread root is not lost.
 */
export function replyHeaders(
  parent: Pick<MessageDetail, "messageId" | "references"> & { inReplyTo?: string | null },
): {
  inReplyTo?: string;
  references: string[];
} {
  const single = parent.inReplyTo?.trim() ?? "";
  const refs =
    parent.references.length > 0
      ? [...parent.references]
      : /^<[^<>\s]+>$/.test(single)
        ? [single]
        : [];
  if (parent.messageId) refs.push(parent.messageId);
  const unique = refs.filter((r, i) => r && refs.indexOf(r) === i);
  // Keep the thread root and the most recent ids, as RFC 5322 §3.6.4 suggests when trimming.
  const trimmed =
    unique.length > MAX_REFERENCES
      ? [unique[0]!, ...unique.slice(unique.length - (MAX_REFERENCES - 1))]
      : unique;
  return parent.messageId
    ? { inReplyTo: parent.messageId, references: trimmed }
    : { references: trimmed };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Recipients of a reply. To = Reply-To, else From. "Responder a todos" adds the parent's To and Cc
 * to Cc, minus the account's own addresses and anyone already in To.
 */
export function replyRecipients(
  parent: Pick<MessageDetail, "from" | "to" | "cc" | "replyTo">,
  ownAddresses: string[],
  all: boolean,
): { to: string[]; cc: string[] } {
  const isOwn = (a: MailAddress) => ownAddresses.some((o) => same(o, a.address));
  const base = parent.replyTo.length > 0 ? parent.replyTo : parent.from;
  const to = base.filter((a) => a.address && !isOwn(a)).map((a) => a.address);
  // Replying to a message the owner sent himself: answer its recipients instead of himself.
  const finalTo = to.length > 0 ? to : parent.to.filter((a) => a.address).map((a) => a.address);
  if (!all) return { to: dedupe(finalTo), cc: [] };
  const cc = [...parent.to, ...parent.cc]
    .filter((a) => a.address && !isOwn(a) && !finalTo.some((t) => same(t, a.address)))
    .map((a) => a.address);
  return { to: dedupe(finalTo), cc: dedupe(cc) };
}

function dedupe(list: string[]): string[] {
  return list.filter((a, i) => list.findIndex((b) => same(a, b)) === i);
}

export function formatAddress(a: MailAddress): string {
  return a.name ? `${a.name} <${a.address}>` : a.address;
}

/** ADR-0028 — the line above a quoted original: "On 10 Dec 2026, 10:00, Tomas <tomas@x.example> wrote:". */
export function replyIntro(parent: Pick<MessageDetail, "from" | "date">): string {
  const who = parent.from[0] ? formatAddress(parent.from[0]) : tr("someone");
  const when = quotedMoment(parent.date);
  return when ? tr("On {when}, {who} wrote:", { when, who }) : tr("{who} wrote:", { who });
}

/** ADR-0028 — the header block above a forwarded original. */
export function forwardIntro(
  parent: Pick<MessageDetail, "from" | "to" | "cc" | "date" | "subject">,
): string {
  const lines = [
    tr("---------- Forwarded message ----------"),
    tr("From: {value}", { value: parent.from.map(formatAddress).join(", ") }),
    tr("Date: {date}", { date: quotedMoment(parent.date) }),
    tr("Subject: {subject}", { subject: parent.subject }),
    tr("To: {value}", { value: parent.to.map(formatAddress).join(", ") }),
  ];
  if (parent.cc.length > 0) lines.push(`Cc: ${parent.cc.map(formatAddress).join(", ")}`);
  return lines.join("\n");
}

/** The plain-text body of a reply: an attribution line and the parent quoted with "> ". */
export function quoteForReply(parent: Pick<MessageDetail, "from" | "date" | "text">): string {
  const quoted = (parent.text ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => (line.startsWith(">") ? `>${line}` : `> ${line}`))
    .join("\n");
  return `\n\n${replyIntro(parent)}\n${quoted}\n`;
}

/** The plain-text body of a forward: the parent's headers, then its text. */
export function bodyForForward(
  parent: Pick<MessageDetail, "from" | "to" | "cc" | "date" | "subject" | "text">,
): string {
  const lines = [
    "",
    "",
    tr("---------- Forwarded message ----------"),
    tr("From: {value}", { value: parent.from.map(formatAddress).join(", ") }),
    tr("Date: {date}", { date: quotedMoment(parent.date) }),
    tr("Subject: {subject}", { subject: parent.subject }),
    tr("To: {value}", { value: parent.to.map(formatAddress).join(", ") }),
  ];
  if (parent.cc.length > 0) lines.push(`Cc: ${parent.cc.map(formatAddress).join(", ")}`);
  lines.push("", (parent.text ?? "").replace(/\r\n/g, "\n"));
  return lines.join("\n");
}
