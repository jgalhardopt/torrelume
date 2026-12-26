/**
 * Correio (ADR-0024 D4) — the contract of `POST /api/mail/send` (docs/02 §9). Pure (zod
 * only): the composer builds the request with it and the route validates with it.
 *
 * The body is `multipart/form-data`: a `message` field holding this JSON, and zero or more `files`
 * parts (the composer's attachments). Sending goes through a route handler, not a Server Action,
 * because a Server Action body is capped at 1 MB and attachments go to 20 MB.
 */
import { tr } from "@/i18n/mail";
import { z } from "zod";

/** Attachments, uploaded and forwarded together (`MAX_ATTACHMENTS_BYTES` in smtp.ts). */
export const MAX_SEND_ATTACHMENT_BYTES = 20 * 1024 * 1024;
/** The whole multipart body: the attachments plus room for the text and the boundaries. */
export const MAX_SEND_BODY_BYTES = MAX_SEND_ATTACHMENT_BYTES + 2 * 1024 * 1024;
export const MAX_SEND_FILES = 20;

const address = z.string().trim().min(3).max(254);
const header = z
  .string()
  .max(998)
  .refine((s) => !/[\r\n]/.test(s), tr("Invalid header."));

export const sendRequestSchema = z.object({
  accountId: z.uuid(),
  to: z.array(address).max(50),
  cc: z.array(address).max(50).default([]),
  bcc: z.array(address).max(50).default([]),
  subject: z.string().max(998).default(""),
  text: z.string().max(1_000_000).default(""),
  /**
   * ADR-0028 D1 — what the owner wrote, as the editor's HTML. When present the server sanitises it,
   * adds the signature and the quote, and writes the text twin itself (`text` is then ignored).
   */
  html: z.string().max(1_000_000).optional(),
  /** Add the account's signature under the message (D2). */
  signature: z.boolean().default(false),
  /** The original under a reply or a forward, as plain text (escaped by the server). */
  quote: z
    .object({
      kind: z.enum(["reply", "forward"]),
      intro: z.string().max(4000),
      text: z.string().max(1_000_000),
    })
    .optional(),
  inReplyTo: header.optional(),
  references: z.array(header).max(50).optional(),
  /** Reencaminhar: attach these parts of a message in the same account (`AttachmentMeta.index`). */
  forward: z
    .object({
      mailbox: z.string().min(1).max(1000),
      uid: z.number().int().min(1).max(4_294_967_295),
      attachments: z.array(z.number().int().min(0).max(499)).max(MAX_SEND_FILES),
    })
    .optional(),
  /** ADR-0028 D3 — the saved draft this message came from; deleted after a successful send. */
  draft: z
    .object({
      mailbox: z.string().min(1).max(1000),
      uid: z.number().int().min(1).max(4_294_967_295),
    })
    .optional(),
  /**
   * ADR-0028 D4 — "Agendar envio": when to send (ISO 8601 with offset, future, at most a year).
   * The message is built and stored now and sent by the outbox timer then.
   */
  sendAt: z.iso.datetime({ offset: true }).optional(),
  /**
   * With `sendAt`: schedule although nothing is running the outbox job. Without it the server refuses
   * then (422, `details.reason: "no_runner"`), so the owner is told before the message is taken.
   */
  withoutRunner: z.boolean().optional(),
});

/** A draft in an account's Drafts folder (ADR-0028 D3). */
export const draftRefSchema = z.object({
  mailbox: z.string().min(1).max(1000),
  uid: z.number().int().min(1).max(4_294_967_295),
});
export type DraftRef = z.infer<typeof draftRefSchema>;

/** `POST /api/mail/draft`: the same fields as a send, recipients optional, and the version it replaces. */
export const draftRequestSchema = sendRequestSchema
  .omit({ sendAt: true, withoutRunner: true })
  .extend({
    replaces: draftRefSchema.optional(),
  });
export type DraftRequest = z.input<typeof draftRequestSchema>;

export type DraftResponse =
  | { ok: true; mailbox: string; uid: number | null; replacedOld: boolean }
  | { ok: false; error: { code: string; message: string; details?: unknown } };

export type SendRequest = z.input<typeof sendRequestSchema>;
export type SendRequestData = z.output<typeof sendRequestSchema>;

export type SendResponse =
  /** `rejected`: recipients the SMTP server refused while it accepted the others (the mail went out). */
  | {
      ok: true;
      messageId: string;
      appended: boolean;
      rejected: string[];
      /** ADR-0028 D4 — set when the message was scheduled instead of sent: its `send_at`. */
      scheduledAt?: string;
    }
  | { ok: false; error: { code: string; message: string; details?: unknown } };
