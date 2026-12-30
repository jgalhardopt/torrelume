import { tr } from "@/i18n/crm";
import type { Metadata } from "next";
import Link from "next/link";

import { listDirectory } from "@/actions/contacts";
import { ContactsDirectory } from "@/components/crm/ContactsDirectory";
import { BUTTON, ErrorState, PageContainer, PageHeader } from "@/components/ui";
import { defaultPhoneCountry } from "@/lib/crm/phone";

export const metadata: Metadata = {
  title: tr("Contacts"),
  robots: { index: false, follow: false },
};

// Cookies decide what RLS returns, so this page is never static.
export const dynamic = "force-dynamic";

/**
 * ADR-0027 — Contactos: the people and organisations of every project. `(admin)/layout`
 * already gated the route; the action checks again. One read (people, organisations, last
 * contact); the search and the filter run in the browser. `?tab=organizacoes` opens the second
 * tab, `?q=` starts with a search.
 */
export default async function ContactosPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[]; q?: string | string[] }>;
}) {
  const params = await searchParams;
  const tab = params.tab === "organizacoes" ? "organizacoes" : "pessoas";
  const query = typeof params.q === "string" ? params.q.slice(0, 80) : "";
  const result = await listDirectory();

  return (
    <PageContainer>
      <PageHeader
        title={tr("Contacts")}
        description={tr(
          "The people and organizations in your projects: call, write and see what was agreed.",
        )}
      />
      {result.ok ? (
        <ContactsDirectory
          // A new tab starts afresh: no search or open form carried over.
          key={tab}
          tab={tab}
          contacts={result.contacts}
          organizations={result.organizations}
          truncated={result.truncated}
          initialQuery={query}
          phoneCountry={defaultPhoneCountry()}
        />
      ) : (
        <ErrorState
          framed
          title={tr("Could not read the contacts.")}
          description={result.error.message}
          action={
            <Link className={BUTTON} href="/contactos">
              {tr("Try again")}
            </Link>
          }
        />
      )}
    </PageContainer>
  );
}
