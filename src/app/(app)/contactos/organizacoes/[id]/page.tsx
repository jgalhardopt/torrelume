import { tr } from "@/i18n/crm";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { getOrganization } from "@/actions/contacts";
import { OrganizationDetailView } from "@/components/crm/OrganizationDetailView";
import { BUTTON, ErrorState, PageContainer } from "@/components/ui";

export const metadata: Metadata = {
  title: tr("Organization"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/** ADR-0027 — one organisation: its people, domains and details. */
export default async function OrganizationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await getOrganization(id);
  if (!result.ok && result.error.code === "not_found") notFound();

  return (
    <PageContainer>
      {result.ok ? (
        <OrganizationDetailView organization={result.organization} />
      ) : (
        <ErrorState
          framed
          title={tr("Could not read this organization.")}
          description={result.error.message}
          action={
            <Link className={BUTTON} href={`/contactos/organizacoes/${encodeURIComponent(id)}`}>
              {tr("Try again")}
            </Link>
          }
        />
      )}
    </PageContainer>
  );
}
