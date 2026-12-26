import { tr } from "@/i18n/crm";
import { PageContainer, Skeleton } from "@/components/ui";

/** ADR-0022 D9 — the shape of Contactos while it loads: a title, then the list. */
export default function ContactosLoading() {
  return (
    <PageContainer>
      <Skeleton className="max-w-xs" label={tr("Loading Contacts")} />
      <Skeleton variant="table-rows" rows={8} columns={1} label={tr("Loading the contact list")} />
    </PageContainer>
  );
}
