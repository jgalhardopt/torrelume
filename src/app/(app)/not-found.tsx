import { tr } from "@/i18n/common";
import Link from "next/link";

import { BUTTON_PRIMARY, EmptyState, PageContainer } from "@/components/ui";

/** Something asked for by its id that does not exist, in a section with no message of its own. */
export default function AdminNotFound() {
  return (
    <PageContainer>
      <EmptyState
        as="h1"
        framed
        title={tr("Not found")}
        description={tr("It may have been deleted, or the link is wrong.")}
        action={
          <Link href="/sala" className={BUTTON_PRIMARY}>
            {tr("Back to the control room")}
          </Link>
        }
      />
    </PageContainer>
  );
}
