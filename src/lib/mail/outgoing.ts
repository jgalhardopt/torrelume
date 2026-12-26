import { tr } from "@/i18n/mail";
import "server-only";

/**
 * What `POST /api/mail/send` and `POST /api/mail/draft` share: reading the multipart
 * request (a JSON `message` and its `files`) within the size caps, collecting the uploaded and the
 * forwarded attachments, and the body as it goes out (ADR-0028 D1–D2: sanitised HTML, the
 * account's signature, the quote, the plain-text twin; v1's plain text when there is no HTML).
 */
import type { NextRequest } from "next/server";
import type { z } from "zod";

import { MAX_BODY_BYTES } from "@/lib/demo/constants";
import { DEMO_MODE } from "@/lib/demo/flag";
import { demoRefusalMessage } from "@/lib/demo/refusal";

import type { MailActionError } from "./action-error";
import { assembleMessage } from "./compose-html";
import { MailError } from "./errors";
import { fetchRawMessage } from "./imap";
import { extractAttachment } from "./parse";
import {
  MAX_SEND_ATTACHMENT_BYTES,
  MAX_SEND_BODY_BYTES,
  MAX_SEND_FILES,
  type SendRequestData,
} from "./send-contract";
import type { MailCredentials, SendAttachment } from "./types";

export const TOO_LARGE = tr("Attachments exceed 20 MB.");

export type ReadFailure = { readonly status: number; readonly message: string };

/** The request's `message` against `schema`, and its uploaded files, or why not. */
export async function readOutgoing<S extends z.ZodType>(
  request: NextRequest,
  schema: S,
): Promise<{ ok: true; input: z.output<S>; files: File[] } | ({ ok: false } & ReadFailure)> {
  const length = Number(request.headers.get("content-length") ?? "NaN");
  if (!Number.isFinite(length))
    return { ok: false, status: 411, message: tr("Request without a size.") };
  if (length > MAX_SEND_BODY_BYTES) return { ok: false, status: 413, message: TOO_LARGE };
  // Anybody may reach this in the demo, and nothing with a file is kept there.
  if (DEMO_MODE && length > MAX_BODY_BYTES) {
    return { ok: false, status: 413, message: demoRefusalMessage("too_long") };
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { ok: false, status: 400, message: tr("Invalid request.") };
  }
  const rawMessage = form.get("message");
  if (typeof rawMessage !== "string")
    return { ok: false, status: 400, message: tr("Invalid request.") };
  let json: unknown;
  try {
    json = JSON.parse(rawMessage);
  } catch {
    return { ok: false, status: 400, message: tr("Invalid request.") };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return { ok: false, status: 422, message: tr("Invalid message.") };
  const files = form.getAll("files").filter((f): f is File => typeof f !== "string");
  return { ok: true, input: parsed.data, files };
}

/**
 * Uploaded files, then the original's parts for a forward, capped together at 20 files and
 * 20 MB. Throws `MailError` (`too_large`, `invalid`, `not_found`).
 */
export async function collectAttachments(
  account: MailCredentials,
  input: Pick<SendRequestData, "forward">,
  files: readonly File[],
): Promise<SendAttachment[]> {
  const forwardCount = input.forward?.attachments.length ?? 0;
  if (files.length + forwardCount > MAX_SEND_FILES) {
    throw new MailError("invalid", tr("Up to {MAX_SEND_FILES} attachments.", { MAX_SEND_FILES }));
  }
  let total = 0;
  const attachments: SendAttachment[] = [];
  for (const file of files) {
    total += file.size;
    if (total > MAX_SEND_ATTACHMENT_BYTES) throw new MailError("too_large", TOO_LARGE);
    attachments.push({
      filename: file.name || tr("attachment"),
      contentType: file.type || "application/octet-stream",
      contentBase64: Buffer.from(await file.arrayBuffer()).toString("base64"),
    });
  }
  if (input.forward && input.forward.attachments.length > 0) {
    const raw = await fetchRawMessage(account, input.forward.mailbox, input.forward.uid);
    if (!raw) throw new MailError("not_found", tr("The original message no longer exists."));
    for (const index of input.forward.attachments) {
      const part = await extractAttachment(raw, index);
      total += part.content.byteLength;
      if (total > MAX_SEND_ATTACHMENT_BYTES) throw new MailError("too_large", TOO_LARGE);
      attachments.push({
        filename: part.filename,
        contentType: part.contentType,
        contentBase64: part.content.toString("base64"),
      });
    }
  }
  return attachments;
}

/**
 * ADR-0028 D1–D2 — the text (and HTML) that goes out. With `html` the server assembles it:
 * sanitised body, the account's signature when asked, the quoted original; `text` is derived.
 * Without `html` it is v1's plain text, unchanged.
 */
export function outgoingBody(
  input: Pick<SendRequestData, "html" | "text" | "signature" | "quote">,
  signatureHtml: string | null,
): { text: string; html?: string } {
  if (input.html === undefined) return { text: input.text };
  const assembled = assembleMessage({
    html: input.html,
    signatureHtml: input.signature ? signatureHtml : null,
    quote: input.quote ?? null,
  });
  return { text: assembled.text, html: assembled.html };
}

/** HTTP status for a mail failure: 413 for the size caps, 422 for input, 404 when gone, else 502. */
export function mailStatus(error: MailActionError): number {
  if (error.details?.mailCode === "too_large") return 413;
  if (error.code === "validation_failed") return 422;
  if (error.code === "not_found") return 404;
  return 502;
}
