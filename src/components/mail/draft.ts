/**
 * What the composer opens with: a new message, a reply, a reply to all, or a forward.
 * Pure (the builders in `@/lib/mail/reply`), so the prefill is tested without rendering.
 */
import { locale } from "@/i18n/config";
import type { QuoteBlock } from "@/lib/mail/compose-options";
import {
  forwardIntro,
  forwardSubject,
  replyHeaders,
  replyIntro,
  replyRecipients,
  replySubject,
} from "@/lib/mail/reply";
import type { MailAccount, MessageDetail } from "@/lib/mail/types";

export type ComposeMode = "new" | "reply" | "replyAll" | "forward" | "draft";

export type Draft = {
  accountId: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  /** v1's plain text; the composer now writes `html` and the original travels in `quote`. */
  text: string;
  /** ADR-0028 D1 — what the owner writes, as the editor's HTML. */
  html: string;
  /** The original under a reply or a forward, assembled by the server. */
  quote?: QuoteBlock;
  inReplyTo?: string;
  references?: string[];
  /** ADR-0028 D3 — the saved copy in the Drafts folder this composer continues. */
  draftRef?: { mailbox: string; uid: number };
  /** Files already attached (a continued draft's attachments, fetched again). */
  files?: File[];
  /** Reencaminhar: the original, whose attachments are sent along (server-side). */
  forward?: { mailbox: string; uid: number; attachments: { index: number; filename: string }[] };
};

export function draftFor(
  mode: ComposeMode,
  accounts: readonly MailAccount[],
  parent?: MessageDetail | null,
): Draft {
  const fallback = accounts[0]?.id ?? "";
  if (mode === "new" || !parent) {
    return { accountId: fallback, to: "", cc: "", bcc: "", subject: "", text: "", html: "" };
  }
  const account = accounts.find((a) => a.id === parent.accountId);
  const own = account ? [account.email, account.username] : [];
  if (mode === "forward") {
    return {
      accountId: parent.accountId,
      to: "",
      cc: "",
      bcc: "",
      subject: forwardSubject(parent.subject),
      text: "",
      html: "",
      quote: {
        kind: "forward",
        intro: forwardIntro(parent),
        text: (parent.text ?? "").replace(/\r\n/g, "\n"),
      },
      forward: {
        mailbox: parent.mailbox,
        uid: parent.uid,
        attachments: parent.attachments
          .filter((a) => !a.inline)
          .map((a) => ({ index: a.index, filename: a.filename })),
      },
    };
  }
  const { to, cc } = replyRecipients(parent, own, mode === "replyAll");
  const headers = replyHeaders(parent);
  return {
    accountId: parent.accountId,
    to: to.join(", "),
    cc: cc.join(", "),
    bcc: "",
    subject: replySubject(parent.subject),
    text: "",
    html: "",
    quote: {
      kind: "reply",
      intro: replyIntro(parent),
      text: (parent.text ?? "").replace(/\r\n/g, "\n"),
    },
    ...(headers.inReplyTo ? { inReplyTo: headers.inReplyTo } : {}),
    references: headers.references,
  };
}

/** "a@x.example, b@y.example; c@z.example" → ["a@x.example", "b@y.example", "c@z.example"]. */
export function splitAddresses(value: string): string[] {
  return value
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mega = (bytes / (1024 * 1024)).toFixed(1);
  return `${locale() === "pt" ? mega.replace(".", ",") : mega} MB`;
}

/** ADR-0028 D3 — "Continuar" on a saved draft: its fields, its whole body in the editor, its files. */
export function draftFromSaved(
  saved: {
    accountId: string;
    mailbox: string;
    uid: number;
    to: string;
    cc: string;
    bcc: string;
    subject: string;
    html: string;
    inReplyTo: string | null;
    references: string[];
  },
  files: File[],
): Draft {
  return {
    accountId: saved.accountId,
    to: saved.to,
    cc: saved.cc,
    bcc: saved.bcc,
    subject: saved.subject,
    text: "",
    html: saved.html,
    ...(saved.inReplyTo ? { inReplyTo: saved.inReplyTo } : {}),
    ...(saved.references.length > 0 ? { references: saved.references } : {}),
    draftRef: { mailbox: saved.mailbox, uid: saved.uid },
    files,
  };
}
