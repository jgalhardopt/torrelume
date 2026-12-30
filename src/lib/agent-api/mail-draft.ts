/**
 * Agent API — Atlas's reply drafts (ADR-0026 D9 and amendment A5, docs/02 §4 addendum
 * "Mail", "Drafts").
 *
 *   POST /api/agent/mail/drafts   → 201 { notice, draft, window, message }   (`mail_draft_save`)
 *
 * Atlas saves a **plain-text reply** to a message whose text it read in the open window, as a draft
 * in that account's Drafts folder. Nothing is sent: there is no SMTP here, no send route for agents,
 * and the owner opens, edits and sends the draft himself (Correio › Rascunhos, or any mail app).
 *
 * **Order (D5, D6).** Validate; then `mail_draft_use` (migration 114) decides **before** Vault or
 * IMAP and writes the one `mail_grant_uses` + `audit_log` pair for the call, with the draft's
 * Message-ID (chosen here, before the build, for that reason). It refuses a reply to a UID Atlas did
 * not read (`body`) in the window the draft is charged to, and leaves everything else to
 * `mail_grant_use(…, 'draft', …)`: Atlas's key with `mail:draft`, an allowed account, a `content`
 * window the owner opened (never a schedule), 10 drafts per window, 10 calls a minute. Then the password,
 * one read-only fetch of the parent's headers, the MIME build and one APPEND. A failure after the
 * gate still counts (A2's rule for reads).
 *
 * **What Atlas controls.** The text (plain, ≤ 20 000 characters, control characters out), and
 * optionally To, Cc (validated single addresses) and the subject (one line). Never a raw header,
 * never Bcc, never HTML or an attachment. In-Reply-To and References come from the parent.
 */
import { interpolate } from "@/i18n/core";
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { ApiError } from "@/lib/auth/errors";
import type { Database } from "@/lib/db/types";
import { AGENT_MAIL_NOTICE } from "@/lib/mail/agent-view";
import { isPlainAddress } from "@/lib/mail/address";
import type { AtlasDraft, AtlasDraftInput, ReplyParent } from "@/lib/mail/agent-draft";
import type { MailCredentials } from "@/lib/mail/types";
import { siteHostname } from "@/lib/site-url";

import { parseJsonBody, runAgentRoute, type AgentDeps, type AgentOutcome } from "./http";
import { guarded, mailRefusal, requireMail } from "./mail";

/* -------------------------------------------------------------------------- */
/* Wiring                                                                     */
/* -------------------------------------------------------------------------- */

export interface MailDraftUseInput {
  keyHash: string;
  accountId: string;
  folder: string;
  replyUid: number;
  draftMessageId: string;
}

/** The `mail_draft_use` answer: the `mail_grant_use` answer, or a fixed refusal code. */
export type MailDraftUseResult =
  | {
      ok: true;
      grant_id: string;
      scope: "headers" | "content";
      expires_at: string;
      drafts_left: number;
    }
  | { ok: false; reason: string };

/** `deps.ts` binds the RPC and the helpers of `src/lib/mail/agent-draft.ts`; a test binds fakes. */
export interface AgentMailDraftDeps {
  use(input: MailDraftUseInput): Promise<MailDraftUseResult>;
  parent(account: MailCredentials, mailbox: string, uid: number): Promise<ReplyParent | null>;
  build(
    account: MailCredentials,
    parent: ReplyParent,
    input: AtlasDraftInput,
    messageId: string,
  ): Promise<AtlasDraft>;
  append(account: MailCredentials, raw: Buffer): Promise<{ mailbox: string; uid: number | null }>;
}

const useResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    grant_id: z.string(),
    scope: z.enum(["headers", "content"]),
    expires_at: z.string(),
    drafts_left: z.number().int(),
  }),
  z.object({ ok: z.literal(false), reason: z.string() }),
]);

/** An answer this code does not know is a refusal, never an allow. */
export function parseDraftUse(data: unknown): MailDraftUseResult {
  const parsed = useResultSchema.safeParse(data);
  return parsed.success ? parsed.data : { ok: false, reason: "unexpected_answer" };
}

/** `mail_draft_use` (migration 114) over the service-role client (`deps.ts`). */
export function createSupabaseMailDraftUse(
  client: SupabaseClient<Database>,
): AgentMailDraftDeps["use"] {
  return async (input) => {
    const { data, error } = await client.rpc("mail_draft_use", {
      p_key_hash: input.keyHash,
      p_account_id: input.accountId,
      p_folder: input.folder,
      p_reply_uid: input.replyUid,
      p_draft_message_id: input.draftMessageId,
    });
    if (error) throw new Error(`supabase: mail_draft_use: ${error.message}`);
    return parseDraftUse(data);
  };
}

/* -------------------------------------------------------------------------- */
/* Contract                                                                   */
/* -------------------------------------------------------------------------- */

/** D9: plain text, the same cap as a text Atlas may read (D4). */
export const DRAFT_TEXT_MAX = 20_000;
/** At most this many addresses in To and in Cc each. */
export const DRAFT_RECIPIENTS_MAX = 10;
export const DRAFTS_PER_WINDOW = 10;

const ONE_LINE = /^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]+$/;

const folderSchema = z.string().min(1).max(200).regex(ONE_LINE, "folder: one line");
const uidSchema = z.number().int().min(1).max(4_294_967_295);
const addressList = z
  .array(z.string().trim().max(320).refine(isPlainAddress, "one plain address"))
  .min(1)
  .max(DRAFT_RECIPIENTS_MAX);

/** Line breaks kept (as \n), tabs kept, every other control character dropped. */
function plainText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/g, "")
    .trim();
}

/**
 * `mail_draft_save` body. Strict: `bcc`, `html`, `headers`, `attachments` or any other key is a 422.
 */
export const mailDraftSaveSchema = z.strictObject({
  account_id: z.uuid(),
  folder: folderSchema.default("INBOX"),
  in_reply_to_uid: uidSchema,
  text: z
    .string()
    .max(DRAFT_TEXT_MAX * 2)
    .transform(plainText)
    .pipe(z.string().min(1).max(DRAFT_TEXT_MAX)),
  subject: z.string().trim().min(1).max(200).regex(ONE_LINE, "subject: one line").optional(),
  to: addressList.optional(),
  cc: addressList.optional(),
  reply_all: z.boolean().default(false),
});

export interface MailDraftSaveResponse {
  notice: string;
  draft: {
    account_id: string;
    folder: string;
    uid: number | null;
    message_id: string;
    in_reply_to_uid: number;
    to: string[];
    cc: string[];
    /** Recipients who are not on the message replied to: the owner should look twice. */
    outside_thread: string[];
    subject: string;
    text_chars: number;
  };
  window: { grant_id: string; expires_at: string; drafts_left: number };
  message: string;
}

/**
 * Recipients that the message replied to does not name. An agent may choose them (D9), and a
 * steered one would: the answer says so, because only the owner's look at the draft stands between
 * it and the address.
 */
export function outsideThread(
  parent: ReplyParent,
  account: Pick<MailCredentials, "email">,
  draft: Pick<AtlasDraft, "to" | "cc">,
): string[] {
  const known = new Set(
    [...parent.from, ...parent.replyTo, ...parent.to, ...parent.cc]
      .map(({ address }) => address)
      .concat(account.email)
      .map((address) => address.trim().toLowerCase()),
  );
  return [...draft.to, ...draft.cc].filter((address) => !known.has(address.trim().toLowerCase()));
}

/** A Message-ID torrelume chooses before the build, so the audit row can carry it. */
export function newDraftMessageId(): string {
  return `<${randomUUID()}.atlas@${siteHostname()}>`;
}

const DRAFT_REFUSALS: Record<string, string> = {
  reply_not_read:
    "Reply only to a message whose text you read in this window (mail_get with content=1, same folder)",
  scope_headers_only: "Drafts need a content window",
  window_limit_reached: `This window's draft limit is used up (${DRAFTS_PER_WINDOW} drafts per window)`,
};

function draftRefusal(reason: string): ApiError {
  const message = DRAFT_REFUSALS[reason];
  return message ? ApiError.forbidden(message, { reason }) : mailRefusal(reason);
}

/* -------------------------------------------------------------------------- */
/* Handler                                                                    */
/* -------------------------------------------------------------------------- */

/** `POST /api/agent/mail/drafts` — `mail_draft_save`. Never sends. */
export function handleMailDraftSave(
  deps: AgentDeps,
  request: Request,
): Promise<AgentOutcome<MailDraftSaveResponse>> {
  const route = "agent.mail.draft";
  // Into the owner's own drafts, which nobody else reads.
  return runAgentRoute(deps, request, { route, scope: null, amountsAllowed: () => true }, (key) =>
    guarded(route, async () => {
      const body = await parseJsonBody(request, mailDraftSaveSchema);
      const mail = requireMail(deps);
      if (!mail.draft) throw ApiError.notImplemented("Drafts are not configured on this server");
      const drafts = mail.draft;

      // The window decides before Vault or IMAP, and its row names the draft by Message-ID.
      const messageId = newDraftMessageId();
      const used = await drafts.use({
        keyHash: key.keyHash,
        accountId: body.account_id,
        folder: body.folder,
        replyUid: body.in_reply_to_uid,
        draftMessageId: messageId,
      });
      if (!used.ok) throw draftRefusal(used.reason);

      const account = await mail.credentials(body.account_id);
      const parent = await drafts.parent(account, body.folder, body.in_reply_to_uid);
      if (!parent) throw ApiError.notFound("Message not found");

      const built = await drafts.build(
        account,
        parent,
        {
          text: body.text,
          subject: body.subject,
          to: body.to,
          cc: body.cc,
          replyAll: body.reply_all,
        },
        messageId,
      );
      const saved = await drafts.append(account, built.raw);
      const outside = outsideThread(parent, account, built);

      return {
        status: 201,
        body: {
          notice: AGENT_MAIL_NOTICE,
          draft: {
            account_id: body.account_id,
            folder: saved.mailbox,
            uid: saved.uid,
            message_id: messageId,
            in_reply_to_uid: body.in_reply_to_uid,
            to: built.to,
            cc: built.cc,
            outside_thread: outside,
            subject: built.subject,
            text_chars: body.text.length,
          },
          window: {
            grant_id: used.grant_id,
            expires_at: used.expires_at,
            drafts_left: used.drafts_left,
          },
          message: [
            interpolate(
              "Saved in Drafts. Nothing was sent: {owner} reviews, edits and sends it from Mail or their mail app.",
            ),
            ...(outside.length === 0
              ? []
              : [
                  interpolate(
                    "Not on the original message: {addresses}. Tell {owner} about these recipients.",
                    { addresses: outside.join(", ") },
                  ),
                ]),
          ].join(" "),
        },
      };
    }),
  );
}
