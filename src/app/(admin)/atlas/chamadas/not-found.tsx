import { tr } from "@/i18n/atlas";
import Link from "next/link";

import { BUTTON, EmptyState, PageContainer } from "@/components/ui";

/** A call that is not there (deleted, or a wrong link), drawn in the shell. */
export default function AtlasCallNotFound() {
  return (
    <PageContainer>
      <EmptyState
        framed
        as="h1"
        title={tr("This call does not exist.")}
        description={tr("It may have been deleted, or the link is wrong.")}
        action={
          <Link className={BUTTON} href="/atlas/chamadas">
            {tr("View calls")}
          </Link>
        }
      />
    </PageContainer>
  );
}
