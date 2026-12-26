import { tr } from "@/i18n/mail";
import "server-only";

/**
 * Correio — a raw RFC 5322 message → `MessageDetail`, with postal-mime (MIME, encoded
 * words, charsets) and `sanitizeEmailHtml`. Never returns attachment bytes; `extractAttachment`
 * does, for the download route.
 */
import PostalMime, { type Address, type Attachment, type Email } from "postal-mime";

import { cleanFilename } from "./download";
import { MailError } from "./errors";
import {
  normaliseCid,
  roughText,
  sanitizeEmailHtml,
  tooHeavyToSanitize,
  type InlineImage,
} from "./sanitize";
import type { AttachmentMeta, MailAddress, MessageDetail } from "./types";

type Raw = string | Uint8Array | ArrayBuffer;

export type ParseContext = {
  accountId: string;
  mailbox: string;
  uid: number;
  seen?: boolean;
  flagged?: boolean;
};

const PARSE_LIMITS = { maxNestingDepth: 50, maxPartCount: 500, maxHeadersSize: 512 * 1024 };

function flatten(list: Address[] | Address | undefined): MailAddress[] {
  const items = list === undefined ? [] : Array.isArray(list) ? list : [list];
  const out: MailAddress[] = [];
  for (const a of items) {
    if (a.group) {
      for (const m of a.group) out.push({ name: m.name ?? "", address: m.address ?? "" });
    } else {
      out.push({ name: a.name ?? "", address: a.address ?? "" });
    }
  }
  return out.filter((a) => a.address || a.name);
}

function toIso(date: string | undefined): string | null {
  if (!date) return null;
  const d = new Date(date);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function bytes(content: Attachment["content"]): Uint8Array {
  if (typeof content === "string") return new TextEncoder().encode(content);
  return content instanceof Uint8Array ? content : new Uint8Array(content);
}

function nonEmpty(id: string | undefined): string | null {
  const v = id?.trim();
  return v ? v : null;
}

/**
 * "Inline" (hidden from the attachment list) only when the HTML body really shows the part as a
 * `cid:` image. `Content-Disposition: inline` alone is not enough: Apple Mail marks every file
 * inline, and a part nothing renders would then be neither shown nor downloadable.
 */
function isInline(a: Attachment, rendered: ReadonlySet<string>): boolean {
  return Boolean(a.contentId) && rendered.has(normaliseCid(a.contentId!));
}

function attachmentName(a: Attachment, index: number): string {
  return cleanFilename(a.filename) || tr("attachment-{n}", { n: index + 1 });
}

async function parseRaw(raw: Raw): Promise<Email> {
  try {
    return await PostalMime.parse(raw, { ...PARSE_LIMITS, attachmentEncoding: "arraybuffer" });
  } catch (err) {
    throw new MailError("server_error", tr("Could not read this message."), { cause: err });
  }
}

export async function parseMessage(raw: Raw, ctx: ParseContext): Promise<MessageDetail> {
  const email = await parseRaw(raw);

  const inlineImages: InlineImage[] = email.attachments
    .filter((a) => a.contentId && a.mimeType.toLowerCase().startsWith("image/"))
    .map((a) => ({ contentId: a.contentId!, contentType: a.mimeType, content: bytes(a.content) }));

  const omitted = email.html ? tooHeavyToSanitize(email.html) : false;
  const sanitized = email.html && !omitted ? sanitizeEmailHtml(email.html, { inlineImages }) : null;

  const rendered = new Set(sanitized?.renderedContentIds ?? []);
  const attachments: AttachmentMeta[] = email.attachments.map((a, index) => ({
    index,
    filename: attachmentName(a, index),
    contentType: a.mimeType,
    size: bytes(a.content).byteLength,
    contentId: a.contentId ? a.contentId.replace(/^<|>$/g, "") : null,
    inline: isInline(a, rendered),
  }));

  return {
    accountId: ctx.accountId,
    mailbox: ctx.mailbox,
    uid: ctx.uid,
    messageId: nonEmpty(email.messageId),
    inReplyTo: nonEmpty(email.inReplyTo),
    references: (email.references ?? "").split(/\s+/).filter(Boolean),
    from: flatten(email.from),
    to: flatten(email.to),
    cc: flatten(email.cc),
    bcc: flatten(email.bcc),
    replyTo: flatten(email.replyTo),
    subject: email.subject ?? "",
    date: toIso(email.date),
    seen: ctx.seen ?? false,
    flagged: ctx.flagged ?? false,
    text: email.text ?? (omitted ? roughText(email.html!) : null),
    sanitizedHtml: sanitized?.html ?? null,
    ...(omitted ? { formattingOmitted: true } : {}),
    attachments,
    remoteImageCount: sanitized?.remoteImageCount ?? 0,
  };
}

export type ExtractedAttachment = { filename: string; contentType: string; content: Buffer };

/** One attachment's bytes, by its `AttachmentMeta.index`. */
export async function extractAttachment(raw: Raw, index: number): Promise<ExtractedAttachment> {
  const email = await parseRaw(raw);
  const a = email.attachments[index];
  if (!a) throw new MailError("not_found", tr("Attachment not found."));
  return {
    filename: attachmentName(a, index),
    contentType: a.mimeType || "application/octet-stream",
    content: Buffer.from(bytes(a.content)),
  };
}
