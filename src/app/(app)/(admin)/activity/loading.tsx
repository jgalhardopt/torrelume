import { tr } from "@/i18n/pages";
import { PageContainer, Skeleton } from "@/components/ui";

/** The shape of Atividade while it loads: a title, then what fills the page. */
export default function AtividadeLoading() {
  return (
    <PageContainer>
      <Skeleton className="max-w-xs" label={tr("Loading Activity")} />
      <Skeleton variant="table-rows" rows={6} columns={3} label={tr("Loading the activity")} />
    </PageContainer>
  );
}
