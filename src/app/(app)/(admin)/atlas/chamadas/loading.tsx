import { tr } from "@/i18n/atlas";
import { PageContainer, Skeleton } from "@/components/ui";

/** "Chamadas" while it loads: a title, then a few rows. */
export default function AtlasCallsLoading() {
  return (
    <PageContainer>
      <Skeleton className="max-w-xs" label={tr("Loading the calls")} />
      <Skeleton variant="table-rows" rows={4} columns={4} label={tr("Loading the calls")} />
    </PageContainer>
  );
}
