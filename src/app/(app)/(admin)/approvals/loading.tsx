import { tr } from "@/i18n/work";
import { PageContainer, Skeleton } from "@/components/ui";

/** The shape of Aprovações while it loads: a title, then what fills the page. */
export default function AprovacoesLoading() {
  return (
    <PageContainer>
      <Skeleton className="max-w-xs" label={tr("Loading Approvals")} />
      <Skeleton variant="table-rows" rows={6} columns={3} label={tr("Loading the request list")} />
    </PageContainer>
  );
}
