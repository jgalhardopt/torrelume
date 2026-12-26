import { tr } from "@/i18n/crm";
import Link from "next/link";

import { BUTTON, EmptyState, PageContainer } from "@/components/ui";

/**
 * A person or an organisation that is not there (deleted, or a wrong link), drawn in
 * the shell like any other page instead of Next's bare white 404.
 */
export default function ContactosNotFound() {
  return (
    <PageContainer>
      <EmptyState
        framed
        as="h1"
        title={tr("This contact does not exist.")}
        description={tr("It may have been deleted, or the link is wrong.")}
        action={
          <Link className={BUTTON} href="/contactos">
            {tr("View contacts")}
          </Link>
        }
      />
    </PageContainer>
  );
}
