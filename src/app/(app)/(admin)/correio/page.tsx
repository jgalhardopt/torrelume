import { tr } from "@/i18n/mail";
import type { Metadata } from "next";
import Link from "next/link";

import { listMailAccountsAction } from "@/actions/mail";
import { MailPanel } from "@/components/mail/MailPanel";
import { BUTTON, ErrorState, PageContainer, PageHeader } from "@/components/ui";

export const metadata: Metadata = {
  title: tr("Mail"),
  robots: { index: false, follow: false },
};

// The admin session decides everything here, and mail is never cached.
export const dynamic = "force-dynamic";

/**
 * ADR-0024 — Correio, the native mail panel. `(admin)/layout.tsx` already gated the
 * route; the action checks again. Only the accounts are read here (a database read): the inbox is
 * IMAP, a login per account, so the panel asks for it after paint.
 *
 * `?interacao=<id>` opens an email linked to a project (from the project's Conversas),
 * found again by its Message-ID.
 */
export default async function CorreioPage({
  searchParams,
}: {
  searchParams: Promise<{ interacao?: string | string[] }>;
}) {
  const [result, params] = await Promise.all([listMailAccountsAction(), searchParams]);
  const interacao = typeof params.interacao === "string" ? params.interacao : null;
  const openInteraction =
    interacao !== null && /^[0-9a-f-]{36}$/i.test(interacao) ? interacao : null;

  return (
    <PageContainer width="wide">
      <PageHeader
        title={tr("Mail")}
        description={tr(
          "Mail from your accounts in one place: read, reply and turn a message into a task.",
        )}
      />
      {result.ok ? (
        <MailPanel initialAccounts={result.accounts} openInteraction={openInteraction} />
      ) : (
        <ErrorState
          framed
          title={tr("Could not read the mail accounts.")}
          description={result.error.message}
          action={
            <Link className={BUTTON} href="/correio">
              {tr("Try again")}
            </Link>
          }
        />
      )}
    </PageContainer>
  );
}
