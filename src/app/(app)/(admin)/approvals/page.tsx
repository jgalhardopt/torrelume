import { tr } from "@/i18n/work";
import type { Metadata } from "next";
import Link from "next/link";

import { listOpenApprovals } from "@/actions/approvals";
import { listMailRequests } from "@/actions/mail-access";
import { MailRequestsList } from "@/components/mail-access/MailRequestsList";
import { BUTTON, ErrorState, PageContainer, PageHeader } from "@/components/ui";
import { ApprovalsBoard } from "@/components/approvals";

export const metadata: Metadata = {
  title: tr("Approvals"),
  robots: { index: false, follow: false },
};

// Cookies decide what RLS returns (approvals/tasks), so this page is never static.
export const dynamic = "force-dynamic";

/**
 * The approvals inbox. `(admin)/layout.tsx` already gated this route, so the page reads
 * straight away. The whole HITL loop used to end at Atlas/the API; this is the browser end of it.
 */
export default async function ApprovalsPage() {
  const [result, mail] = await Promise.all([listOpenApprovals(), listMailRequests()]);
  const approvals = result.ok ? result.approvals : [];
  // Atlas's mail request is not an `approvals` row; it is listed above them.
  const mailRequests = mail.ok ? mail.requests : [];

  return (
    <PageContainer>
      <PageHeader
        title={tr("Approvals")}
        description={tr("Approval requests from agents that are waiting for your decision.")}
      />

      {result.ok ? null : (
        <ErrorState
          framed
          title={tr("Could not read the approvals.")}
          description={result.error.message}
          // J (ADR-0022 D9) — what to do: a retry, as on the other pages.
          action={
            <Link className={BUTTON} href="/approvals">
              {tr("Try again")}
            </Link>
          }
        />
      )}

      {mail.ok ? null : (
        // Never a silent "no request": a waiting one lapses in 15 minutes.
        <p role="alert" className="text-terracotta text-sm" data-testid="mail-requests-error">
          {tr("Could not read the mail requests from Atlas. {message}", {
            message: mail.error.message,
          })}
        </p>
      )}
      <MailRequestsList requests={mailRequests} />

      {/* On a failed read, show the error alone: an empty list here would claim
          "no pending approvals" when the truth is simply unknown. */}
      {result.ok ? (
        <ApprovalsBoard approvals={approvals} hideEmpty={mailRequests.length > 0 || !mail.ok} />
      ) : null}
    </PageContainer>
  );
}
