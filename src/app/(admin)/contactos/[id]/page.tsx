import { tr } from "@/i18n/crm";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { getContact } from "@/actions/contacts";
import { ContactDetailView } from "@/components/crm/ContactDetailView";
import { BUTTON, ErrorState, PageContainer } from "@/components/ui";

export const metadata: Metadata = {
  title: tr("Contact"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * ADR-0027 — one person: details, projects, conversations, open next steps. An id
 * that is not a uuid, or no longer there, is a 404.
 */
export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await getContact(id);
  if (!result.ok && result.error.code === "not_found") notFound();

  return (
    <PageContainer>
      {result.ok ? (
        <ContactDetailView contact={result.contact} organizations={result.organizations} />
      ) : (
        <ErrorState
          framed
          title={tr("Could not read this person.")}
          description={result.error.message}
          action={
            <Link className={BUTTON} href={`/contactos/${encodeURIComponent(id)}`}>
              {tr("Try again")}
            </Link>
          }
        />
      )}
    </PageContainer>
  );
}
