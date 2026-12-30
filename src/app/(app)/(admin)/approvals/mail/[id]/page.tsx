import { tr } from "@/i18n/work";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { getMailRequest } from "@/actions/mail-access";
import { MailDecision } from "@/components/mail-access/MailDecision";
import { BUTTON, ErrorState, PageContainer, PageHeader } from "@/components/ui";

export const metadata: Metadata = {
  title: tr("Mail request"),
  robots: { index: false, follow: false },
};

// The admin session decides what RLS returns, and the request's state is live.
export const dynamic = "force-dynamic";

/**
 * ADR-0026 D2.3 — the owner decides one of Atlas's mail requests. `(admin)/layout.tsx` and
 * the proxy gated the page (admin session + fresh email code); the decision itself checks both
 * again (`requireFreshAdmin`). A request that was decided, lapsed or closed is still shown,
 * read-only; an unknown id is a 404.
 */
export default async function MailRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await getMailRequest(id);
  if (!result.ok && result.error.code === "not_found") notFound();

  return (
    <PageContainer>
      <PageHeader
        title={tr("Mail request")}
        description={tr("What Atlas is asking to read, and for how long. Only you decide.")}
      />
      {result.ok ? (
        <MailDecision request={result.request} now={new Date().toISOString()} />
      ) : (
        <ErrorState
          framed
          title={tr("Could not read the request.")}
          description={result.error.message}
          action={
            <Link className={BUTTON} href={`/approvals/mail/${id}`}>
              {tr("Try again")}
            </Link>
          }
        />
      )}
    </PageContainer>
  );
}
