"use client";

/**
 * Gallery for the Correio composer (ADR-0028): the formatted editor, an account
 * signature and a folded quote. "Enviar" would call the real route; this page is for looking.
 */
import { Composer } from "@/components/mail/Composer";
import { draftFor } from "@/components/mail/draft";
import { PageContainer } from "@/components/ui";
import type { MailAccount, MessageDetail } from "@/lib/mail/types";

const ACCOUNT: MailAccount = {
  id: "30000000-0000-4000-8000-000000000001",
  label: "Example Studio",
  email: "alex@example.test",
  imapHost: "imap.example.com",
  imapPort: 993,
  imapTls: true,
  smtpHost: "smtp.example.com",
  smtpPort: 465,
  smtpTls: true,
  username: "alex@example.test",
  appendSent: true,
  sortOrder: 0,
  hasPassword: true,
  fromName: "Alex Morgan",
  signatureHtml:
    '<p><strong>Alex Morgan</strong><br />Example Studio · <a href="https://example.test">example.test</a></p>',
};

const PARENT = {
  accountId: ACCOUNT.id,
  mailbox: "INBOX",
  uid: 7,
  subject: "Renovation quote",
  from: [{ name: "Tomas Vidal", address: "tomas@fennimoor.example" }],
  to: [{ name: "", address: ACCOUNT.email }],
  cc: [],
  bcc: [],
  replyTo: [],
  inReplyTo: null,
  seen: true,
  flagged: false,
  date: "2026-12-10T09:12:00Z",
  text: "Good morning Alex,\n\nCan you send me the revised proposal by Friday?\n\nThanks,\nTomas",
  attachments: [],
  messageId: "<abc@fennimoor.example>",
  references: [],
} as unknown as MessageDetail;

export default function ComposerGalleryPage() {
  return (
    <PageContainer>
      <h1 className="text-xl font-semibold">Mail: composer</h1>
      <p className="text-text-muted text-sm">Sample data; do not send. /dev/components/composer</p>
      <div className="border-border mt-6 max-w-3xl rounded-panel border">
        <Composer
          mode="reply"
          accounts={[ACCOUNT]}
          initial={draftFor("reply", [ACCOUNT], PARENT)}
          onClose={() => {}}
          onSent={() => {}}
        />
      </div>
    </PageContainer>
  );
}
