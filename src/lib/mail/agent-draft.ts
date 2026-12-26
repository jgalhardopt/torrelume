import { tr } from "@/i18n/mail";
import "server-only";

/**
 * ADR-0026 D9, amendment A5 — the IMAP and MIME side of Atlas's reply drafts.
 *
 * Two IMAP calls, each its own connection (like every helper in imap.ts):
 *
 *   fetchReplyParent   the message Atlas replies to: EXAMINE (read-only) and one UID FETCH of its
 *                      ENVELOPE plus `BODY.PEEK[HEADER.FIELDS (REFERENCES)]`. No body, no flag:
 *                      the original stays exactly as the owner left it (no `\Seen`, no `\Answered`).
 *   appendAtlasDraft   one APPEND to the account's Drafts folder with `\Draft \Seen` (the Correio's
 *                      own flags, ADR-0028 D3). Nothing else: no search, no delete, no other draft
 *                      touched, never SMTP.
 *
 * The draft is plain text. Atlas never writes a header: In-Reply-To and References come from the
 * parent (replyHeaders), To/Cc default to the reply recipients and the subject to "Re: …"; Atlas may
 * only replace To, Cc and the subject with validated one-line values (mail-draft.ts). It carries the
 * Correio's `X-Torrelume-Draft: 1` (so "Continuar" in the Correio replaces it on save, as with the owner's own
 * drafts) and `X-Torrelume-Draft-By: atlas`, which tells the two apart.
 */
import { htmlToText } from "./compose-html";
import { draftsPath, toMailboxInfo, withImap, withMailbox } from "./imap";
import { MailError } from "./errors";
import { replyHeaders, replyRecipients, replySubject } from "./reply";
import { buildRawMessage, type BuiltMessage } from "./smtp";
import type { MailAddress, MailCredentials } from "./types";

/** The header that says Atlas wrote a draft; its value is always `atlas`. */
export const ATLAS_DRAFT_HEADER = "X-Torrelume-Draft-By";
export const ATLAS_DRAFT_BY = "atlas";

/** What a reply needs from its parent. Never the body. */
export type ReplyParent = {
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  subject: string;
  from: MailAddress[];
  to: MailAddress[];
  cc: MailAddress[];
  replyTo: MailAddress[];
};

/** ENVELOPE + the References header only: imapflow sends `BODY.PEEK[HEADER.FIELDS (REFERENCES)]`. */
export const PARENT_FETCH = { uid: true, envelope: true, headers: ["references"] } as const;

const MAX_PARENT_REFERENCES = 50;

/** The Correio's own address check (smtp.ts): one @, no spaces, brackets, commas or quotes. */
export const PLAIN_ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
/** smtp.ts's MAX_RECIPIENTS: a draft over it would fail to build after the window counted it. */
const MAX_DRAFT_RECIPIENTS = 50;

function addresses(list: { name?: string; address?: string }[] | undefined): MailAddress[] {
  return (list ?? [])
    .slice(0, 50)
    .map((a) => ({ name: a.name ?? "", address: a.address ?? "" }))
    .filter((a) => a.address !== "");
}

/** Message ids from a raw `References:` header block (folded lines included). */
export function parseReferences(raw: Buffer | string | undefined): string[] {
  if (!raw) return [];
  const text = typeof raw === "string" ? raw : raw.toString("utf8");
  return (text.match(/<[^<>\s]{1,250}>/g) ?? []).slice(0, MAX_PARENT_REFERENCES);
}

/** The parent's reply headers, or null when the UID is gone. Read-only; no body, no flag. */
export async function fetchReplyParent(
  account: MailCredentials,
  mailbox: string,
  uid: number,
): Promise<ReplyParent | null> {
  return withImap(account, (client) =>
    withMailbox(
      client,
      mailbox,
      async () => {
        const found = await client.fetchOne(
          String(uid),
          { ...PARENT_FETCH, headers: [...PARENT_FETCH.headers] },
          { uid: true },
        );
        if (!found) return null;
        const env = found.envelope;
        return {
          messageId: env?.messageId ?? null,
          inReplyTo: env?.inReplyTo ?? null,
          references: parseReferences(found.headers),
          subject: env?.subject ?? "",
          from: addresses(env?.from),
          to: addresses(env?.to),
          cc: addresses(env?.cc),
          replyTo: addresses(env?.replyTo),
        };
      },
      { readOnly: true },
    ),
  );
}

/** APPENDs Atlas's draft to Drafts with `\Draft \Seen`. Touches nothing else. */
export async function appendAtlasDraft(
  account: MailCredentials,
  raw: Buffer,
): Promise<{ mailbox: string; uid: number | null }> {
  return withImap(account, async (client) => {
    const path = draftsPath((await client.list()).map(toMailboxInfo));
    if (!path) throw new MailError("no_folder", tr("This account has no drafts folder."));
    const res = await client.append(path, raw, ["\\Draft", "\\Seen"], new Date());
    if (!res) throw new MailError("server_error", tr("The server refused to save the draft."));
    return { mailbox: path, uid: typeof res.uid === "number" ? res.uid : null };
  });
}

export type AtlasDraftInput = {
  text: string;
  subject?: string | undefined;
  to?: string[] | undefined;
  cc?: string[] | undefined;
  replyAll: boolean;
};

export type AtlasDraft = BuiltMessage & { to: string[]; cc: string[]; subject: string };

/**
 * The plain-text reply: Atlas's text, then the account's signature as text after "-- " (the same
 * text twin the Correio writes), with the account's sender name. "Continuar" in the Correio opens
 * the whole body, so the signature is not added twice there.
 */
export async function buildAtlasDraft(
  account: MailCredentials,
  parent: ReplyParent,
  input: AtlasDraftInput,
  messageId: string,
): Promise<AtlasDraft> {
  // Addresses taken from the parent pass the builder's own check here, so an odd one (`root@localhost`)
  // or a huge reply-all drops out instead of failing the build after the draft was counted. A draft
  // may have no recipient: the owner adds one.
  const derived = replyRecipients(parent, [account.email], input.replyAll);
  const usable = (list: string[]) => list.filter((a) => PLAIN_ADDRESS.test(a));
  const to = (input.to ?? usable(derived.to)).slice(0, MAX_DRAFT_RECIPIENTS);
  const cc = (input.cc ?? (input.to ? [] : usable(derived.cc))).slice(
    0,
    MAX_DRAFT_RECIPIENTS - to.length,
  );
  const subject = input.subject ?? replySubject(parent.subject);
  const signature = account.signatureHtml ? htmlToText(account.signatureHtml) : "";
  // CRLF line ends: nodemailer keeps a bare LF as it is, and an IMAP APPEND literal is CRLF text.
  const text = (signature ? `${input.text}\n\n-- \n${signature}\n` : `${input.text}\n`)
    .replace(/\r\n?/g, "\n")
    .replace(/\n/g, "\r\n");
  const thread = replyHeaders(parent);
  const built = await buildRawMessage(
    account,
    {
      accountId: account.id,
      ...(account.fromName ? { fromName: account.fromName } : {}),
      to,
      cc,
      subject,
      text,
      ...(thread.inReplyTo ? { inReplyTo: thread.inReplyTo } : {}),
      references: thread.references,
    },
    { draft: true, messageId, extraHeaders: { [ATLAS_DRAFT_HEADER]: ATLAS_DRAFT_BY } },
  );
  return { ...built, to, cc, subject };
}
