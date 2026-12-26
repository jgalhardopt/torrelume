import { tr } from "@/i18n/crm";
import { PageContainer, Skeleton } from "@/components/ui";

/** A person's page while it loads. */
export default function ContactLoading() {
  return (
    <PageContainer>
      <Skeleton className="max-w-xs" label={tr("Loading the person")} />
      <Skeleton lines={3} label={tr("Loading conversations")} />
    </PageContainer>
  );
}
